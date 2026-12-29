//! Private, explicitly enabled local MCP transport.
#![allow(dead_code)] // Native Settings will wire the transport in issue #15.
mod dispatch;
mod session;
mod socket;

use crate::ssh::agent_reads::ApprovedServer as ProfileGrant;
