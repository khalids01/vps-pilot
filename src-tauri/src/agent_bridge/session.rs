use super::locked_review::{Approved, Intent, Review};
use pilot_contract::local::Peer;
use pilot_contract::{Error, Field, OverviewArgs};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::watch;
use uuid::Uuid;

const REVIEW_WINDOW: Duration = Duration::from_secs(60);
const SESSION_TTL: Duration = Duration::from_secs(15 * 60);

#[derive(Clone)]
pub(super) enum Decision {
    Pending,
    Granted(Grant),
    Revoked(Error),
}

#[derive(Clone)]
pub(super) struct Grant {
    pub profiles: Arc<[super::ProfileGrant]>,
    pub expires: Instant,
    pub epoch: u64,
    pub pm2: bool,
}

#[derive(Default)]
pub(super) struct Pairing(Mutex<Option<Entry>>, Mutex<Option<NextRead>>);

struct NextRead {
    lease: Uuid,
    review: Option<Review>,
    approved: Option<Approved>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReadStatus {
    pub(super) id: String,
    pub(super) alias: Option<String>,
    pub(super) fields: Option<Vec<Field>>,
}

struct Entry {
    id: Uuid,
    pid: i32,
    review_deadline: Instant,
    decision: watch::Sender<Decision>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReviewState {
    pub id: String,
    pub pid: i32,
    pub granted: bool,
}

pub(super) struct Lease {
    pub pairing: Arc<Pairing>,
    pub id: Uuid,
    pub peer: Peer,
    pub decision: watch::Receiver<Decision>,
}

impl Pairing {
    pub fn begin(self: &Arc<Self>, peer: Peer) -> Result<Lease, Error> {
        let mut active = self.0.lock().map_err(|_| Error::AppUnavailable)?;
        if active.is_some() {
            return Err(Error::Busy);
        }
        let id = Uuid::new_v4();
        let (decision, receiver) = watch::channel(Decision::Pending);
        *active = Some(Entry {
            id,
            pid: peer.pid,
            review_deadline: Instant::now() + REVIEW_WINDOW,
            decision,
        });
        Ok(Lease {
            pairing: self.clone(),
            id,
            peer,
            decision: receiver,
        })
    }

    pub fn state(&self) -> Option<ReviewState> {
        let active = self.0.lock().ok()?;
        let entry = active.as_ref()?;
        let granted = match &*entry.decision.borrow() {
            Decision::Pending if Instant::now() < entry.review_deadline => false,
            Decision::Granted(grant) if Instant::now() < grant.expires => true,
            _ => return None,
        };
        Some(ReviewState {
            id: entry.id.to_string(),
            pid: entry.pid,
            granted,
        })
    }

    pub fn approve(
        &self,
        id: Uuid,
        profiles: Vec<super::ProfileGrant>,
        epoch: u64,
        pm2: bool,
    ) -> Result<(), Error> {
        let active = self.0.lock().map_err(|_| Error::AppUnavailable)?;
        let entry = active
            .as_ref()
            .filter(|entry| {
                entry.id == id
                    && Instant::now() < entry.review_deadline
                    && matches!(&*entry.decision.borrow(), Decision::Pending)
            })
            .ok_or(Error::ApprovalRequired)?;
        if profiles.is_empty() {
            return Err(Error::ApprovalRequired);
        }
        entry
            .decision
            .send(Decision::Granted(Grant {
                profiles: profiles.into(),
                expires: Instant::now() + SESSION_TTL,
                epoch,
                pm2,
            }))
            .map_err(|_| Error::ApprovalRequired)
    }

    pub fn read_status(&self, lock: (u64, bool)) -> Option<ReadStatus> {
        if lock.1 {
            return None;
        }
        let active = self.0.lock().ok()?;
        let entry = active.as_ref()?;
        let next = self.1.lock().ok()?;
        let slot = next.as_ref().filter(|slot| slot.lease == entry.id)?;
        let review = slot
            .review
            .as_ref()
            .filter(|review| review.valid(lock, Instant::now()))?;
        let intent = review.inspect(lock, Instant::now());
        let alias =
            if let (Some(intent), Decision::Granted(grant)) = (intent, &*entry.decision.borrow()) {
                grant
                    .profiles
                    .iter()
                    .find(|profile| profile.server_id == intent.overview.server_id)
                    .map(|profile| profile.alias.clone())
            } else {
                None
            };
        Some(ReadStatus {
            id: intent.map_or_else(|| entry.id.to_string(), |intent| intent.id.to_string()),
            alias,
            fields: intent.map(|intent| {
                intent
                    .overview
                    .fields
                    .clone()
                    .unwrap_or(vec![Field::Root, Field::Memory])
            }),
        })
    }

    pub fn review_read(
        &self,
        id: Uuid,
        lock: (u64, bool),
        approve: Option<bool>,
    ) -> Result<(), Error> {
        let active = self.0.lock().map_err(|_| Error::AppUnavailable)?;
        let entry = active.as_ref().ok_or(Error::ApprovalRequired)?;
        let decision = entry.decision.borrow();
        let Decision::Granted(grant) = &*decision else {
            return Err(Error::ApprovalRequired);
        };
        if lock.1 || Instant::now() >= grant.expires {
            return Err(Error::ApprovalRequired);
        }
        let mut next = self.1.lock().map_err(|_| Error::AppUnavailable)?;
        if let Some(approve) = approve {
            let slot = next
                .as_mut()
                .filter(|slot| slot.lease == entry.id)
                .ok_or(Error::ApprovalRequired)?;
            let now = Instant::now();
            if slot
                .review
                .as_ref()
                .and_then(|review| review.inspect(lock, now))
                .is_none_or(|intent| intent.id != id)
            {
                return Err(Error::ApprovalRequired);
            }
            let review = slot.review.take().ok_or(Error::ApprovalRequired)?;
            if approve {
                slot.approved = review.approve(entry.id, id, lock, now);
            }
        } else {
            if id != entry.id || lock.0 != grant.epoch {
                return Err(Error::ApprovalRequired);
            }
            *next = Some(NextRead {
                lease: id,
                review: Review::arm(id, lock, Instant::now()),
                approved: None,
            });
        }
        Ok(())
    }

    pub fn revoke(&self, id: Option<Uuid>, reason: Error) {
        if let Ok(active) = self.0.lock() {
            if let Some(entry) = active
                .as_ref()
                .filter(|entry| id.is_none_or(|id| id == entry.id))
            {
                entry.decision.send_replace(Decision::Revoked(reason));
            }
        }
    }
}

impl Lease {
    pub fn armed(&self, lock: (u64, bool)) -> bool {
        self.pairing.1.lock().is_ok_and(|next| {
            next.as_ref().is_some_and(|slot| {
                slot.lease == self.id
                    && slot
                        .review
                        .as_ref()
                        .is_some_and(|review| review.valid(lock, Instant::now()))
            })
        })
    }

    pub fn queue_read(&self, lock: (u64, bool), args: OverviewArgs) -> Result<(), Error> {
        let grant = self.grant()?;
        if !grant
            .profiles
            .iter()
            .any(|profile| profile.server_id == args.server_id)
        {
            return Err(Error::TargetUnavailable);
        }
        let mut next = self.pairing.1.lock().map_err(|_| Error::AppUnavailable)?;
        let review = next
            .as_mut()
            .filter(|slot| slot.lease == self.id)
            .and_then(|slot| slot.review.as_mut())
            .ok_or(Error::AppLocked)?;
        review
            .queue(
                self.id,
                lock,
                Instant::now(),
                Intent {
                    id: Uuid::new_v4(),
                    overview: args,
                },
            )
            .then_some(())
            .ok_or(Error::AppLocked)
    }

    pub async fn await_read(
        &self,
        snapshot: impl Fn() -> Option<(u64, bool)>,
    ) -> Result<Approved, Error> {
        loop {
            let lock = snapshot().ok_or(Error::AppLocked)?;
            self.grant()?;
            {
                let mut next = self.pairing.1.lock().map_err(|_| Error::AppUnavailable)?;
                let slot = next
                    .as_mut()
                    .filter(|slot| slot.lease == self.id)
                    .ok_or(Error::ApprovalRequired)?;
                if let Some(approved) = slot.approved.take() {
                    return approved
                        .can_release(lock)
                        .then_some(approved)
                        .ok_or(Error::AppLocked);
                }
                if slot
                    .review
                    .as_ref()
                    .is_none_or(|review| !review.valid(lock, Instant::now()))
                {
                    return Err(Error::ApprovalRequired);
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    pub async fn wait_for_review(&mut self) -> Result<(), Error> {
        tokio::time::timeout(REVIEW_WINDOW, async {
            loop {
                match &*self.decision.borrow_and_update() {
                    Decision::Granted(_) if self.peer.alive() => return Ok(()),
                    Decision::Revoked(error) => return Err(*error),
                    Decision::Granted(_) => return Err(Error::ApprovalRequired),
                    Decision::Pending => {}
                }
                self.decision
                    .changed()
                    .await
                    .map_err(|_| Error::ApprovalRequired)?;
            }
        })
        .await
        .unwrap_or(Err(Error::ApprovalRequired))
    }

    pub fn grant(&self) -> Result<Grant, Error> {
        match &*self.decision.borrow() {
            Decision::Granted(grant) if Instant::now() < grant.expires && self.peer.alive() => {
                Ok(grant.clone())
            }
            Decision::Revoked(error) => Err(*error),
            _ => Err(Error::ApprovalRequired),
        }
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut active) = self.pairing.0.lock() {
            if active.as_ref().is_some_and(|entry| entry.id == self.id) {
                *active = None;
                if let Ok(mut next) = self.pairing.1.lock() {
                    *next = None;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pilot_contract::local::Executable;
    use std::os::unix::net::UnixStream;

    #[tokio::test]
    async fn live_pairing_requires_native_approval_and_cannot_be_replayed() {
        let pairing = Arc::new(Pairing::default());
        let expected = Executable::open(&std::env::current_exe().unwrap()).unwrap();
        let (left, right) = UnixStream::pair().unwrap();
        let mut lease = pairing.begin(expected.verify(&left).unwrap()).unwrap();
        assert!(matches!(lease.grant(), Err(Error::ApprovalRequired)));
        assert!(matches!(
            pairing.begin(expected.verify(&right).unwrap()),
            Err(Error::Busy)
        ));
        let scope = || {
            vec![super::super::ProfileGrant {
                profile_id: "profile".into(),
                revision: "revision".into(),
                server_id: "opaque".into(),
                alias: "fixture".into(),
            }]
        };
        assert_eq!(
            pairing.approve(Uuid::new_v4(), scope(), 0, false),
            Err(Error::ApprovalRequired)
        );
        let id = lease.id;
        pairing.approve(id, scope(), 0, false).unwrap();
        lease.wait_for_review().await.unwrap();
        assert_eq!(lease.grant().unwrap().profiles[0].server_id, "opaque");
        assert_eq!(
            pairing.approve(id, scope(), 0, false),
            Err(Error::ApprovalRequired)
        );
        drop(lease);
        let _new_lease = pairing.begin(expected.verify(&left).unwrap()).unwrap();
        assert_eq!(
            pairing.approve(id, scope(), 0, false),
            Err(Error::ApprovalRequired)
        );
    }
}
