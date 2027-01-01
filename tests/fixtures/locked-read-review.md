# One-shot locked reads

This opt-in flow uses an already paired local companion and a known opaque
server ID. With app lock enabled and VPS Pilot unlocked, approve normal access
to a disposable profile, then choose **Review next read** in Settings. Within
30 seconds of arming, switch to the local chat and request an overview for the
known ID. Return to VPS Pilot, unlock normally, and review the exact profile
and fields. Choose **Approve this read** or **Reject read**.

The arm is bound to the live companion connection. A queued request carries no
new grant and performs no SSH work until approval. Timeout, disconnect,
revocation, or another lock invalidates it. Successful one-shot reads close
the session. The normal focus-loss lock remains active. Without an arm,
locked requests still return `APP_LOCKED`.

Run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib agent_bridge`
for pairing, rejection, disconnect and lock checks through a local socket.
Run the same command with `locked_review` for epoch checks and the disposable
SSH read. Verify the window focus transition separately in a local desktop chat.
