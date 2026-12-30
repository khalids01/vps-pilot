# Locked-user read review prototype

Run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib locked_review`.
The prototype is compiled only for tests. It exercises the native lock and
reads from the disposable loopback SSH fixture.

The approved interaction is **Review next read** while unlocked. The arm covers
one lock transition and one read. The fixture uses a 30-second window from
arming, so an intent can never wait longer than 30 seconds. The pending intent
carries a peer, request ID, opaque target, and exact root or memory fields.
Before normal unlock, the UI would show only that a request is pending. After
unlock, native review must show the peer, target, and requested fields. Approval
is single-use. The fixture checks the same unlocked generation before reading
and before releasing the result.

Timeout and a second lock invalidate the intent. Rejection or connection
teardown drops the owned review. The fixture models that ownership explicitly.
A desktop implementation still needs to connect the state machine to socket
teardown and native Settings, show the pending indicator, and test the focus
transition in a real window. Existing desktop clients still receive
`APP_LOCKED`.
