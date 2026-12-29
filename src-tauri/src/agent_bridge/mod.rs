//! Private, explicitly enabled local MCP transport.
#![allow(dead_code)] // Native Settings will wire the transport in issue #15.
mod session;
mod socket;

#[derive(Clone)]
struct ProfileGrant {
    profile_id: String,
    revision: String,
    server_id: String,
    alias: String,
}
