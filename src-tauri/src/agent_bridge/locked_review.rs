//! One-shot intent consent. Queued inputs never carry a grant or run SSH.
use pilot_contract::OverviewArgs;
use std::time::{Duration, Instant};
use uuid::Uuid;

const REVIEW_WINDOW: Duration = Duration::from_secs(30);

pub(crate) struct Intent {
    pub(crate) id: Uuid,
    pub(crate) overview: OverviewArgs,
}

pub(crate) struct Review {
    peer: Uuid,
    epoch: u64,
    deadline: Instant,
    pending: Option<Intent>,
}

pub(crate) struct Approved {
    pub(crate) overview: OverviewArgs,
    epoch: u64,
    deadline: Instant,
}

impl Review {
    pub(crate) fn arm(peer: Uuid, lock: (u64, bool), now: Instant) -> Option<Self> {
        let (epoch, locked) = lock;
        (!locked).then_some(Self {
            peer,
            epoch: epoch.wrapping_add(1),
            deadline: now + REVIEW_WINDOW,
            pending: None,
        })
    }

    pub(crate) fn queue(
        &mut self,
        peer: Uuid,
        lock: (u64, bool),
        now: Instant,
        intent: Intent,
    ) -> bool {
        if peer != self.peer
            || lock != (self.epoch, true)
            || now >= self.deadline
            || self.pending.is_some()
        {
            return false;
        }
        self.pending = Some(intent);
        true
    }

    pub(crate) fn inspect(&self, lock: (u64, bool), now: Instant) -> Option<&Intent> {
        if lock == (self.epoch, false) && now < self.deadline {
            self.pending.as_ref()
        } else {
            None
        }
    }

    pub(crate) fn approve(
        self,
        peer: Uuid,
        id: Uuid,
        lock: (u64, bool),
        now: Instant,
    ) -> Option<Approved> {
        if peer != self.peer || self.inspect(lock, now)?.id != id {
            return None;
        }
        Some(Approved {
            overview: self.pending?.overview,
            epoch: self.epoch,
            deadline: self.deadline,
        })
    }

    pub(crate) fn valid(&self, lock: (u64, bool), now: Instant) -> bool {
        now < self.deadline && (lock.0 == self.epoch || lock == (self.epoch.wrapping_sub(1), false))
    }
}

impl Approved {
    pub(crate) fn can_release(&self, lock: (u64, bool)) -> bool {
        lock == (self.epoch, false) && Instant::now() < self.deadline
    }
}

#[test]
fn locked_review_rejects_other_peers_and_expires_on_timeout_or_relock() {
    let now = Instant::now();
    let owner = Uuid::new_v4();
    let id = Uuid::new_v4();
    let intent = || Intent {
        id,
        overview: OverviewArgs {
            server_id: "fixture".into(),
            fields: Some(vec![pilot_contract::Field::Root]),
            max_age_s: Some(0),
        },
    };

    for canceled_by in [
        "timeout",
        "relock",
        "rejected",
        "disconnect",
        "wrong request",
    ] {
        let mut review = Review::arm(owner, (0, false), now).unwrap();
        assert!(!review.queue(Uuid::new_v4(), (1, true), now, intent()));
        assert!(review.queue(owner, (1, true), now, intent()));
        assert!(!review.queue(owner, (1, true), now, intent()));
        assert!(review.inspect((1, true), now).is_none());
        match canceled_by {
            "timeout" => assert!(review
                .approve(owner, id, (1, false), now + REVIEW_WINDOW)
                .is_none()),
            "relock" => assert!(review.approve(owner, id, (2, false), now).is_none()),
            "wrong request" => assert!(review
                .approve(owner, Uuid::new_v4(), (1, false), now)
                .is_none()),
            _ => drop(review),
        }
    }
}
