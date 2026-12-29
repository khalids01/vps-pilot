use pilot_contract::local::Peer;
use pilot_contract::Error;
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
}

#[derive(Default)]
pub(super) struct Pairing(Mutex<Option<Entry>>);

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
            }))
            .map_err(|_| Error::ApprovalRequired)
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
            pairing.approve(Uuid::new_v4(), scope(), 0),
            Err(Error::ApprovalRequired)
        );
        let id = lease.id;
        pairing.approve(id, scope(), 0).unwrap();
        lease.wait_for_review().await.unwrap();
        assert_eq!(lease.grant().unwrap().profiles[0].server_id, "opaque");
        assert_eq!(
            pairing.approve(id, scope(), 0),
            Err(Error::ApprovalRequired)
        );
        drop(lease);
        let _new_lease = pairing.begin(expected.verify(&left).unwrap()).unwrap();
        assert_eq!(
            pairing.approve(id, scope(), 0),
            Err(Error::ApprovalRequired)
        );
    }
}
