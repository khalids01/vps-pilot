//! Linux live-peer identity shared by the local MCP endpoints.
use nix::poll::{poll, PollFd, PollFlags, PollTimeout};
use nix::sys::socket::{getsockopt, sockopt};
use nix::unistd::geteuid;
use std::fs;
use std::io::{self, ErrorKind};
use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

pub const DIRECTORY: &str = "com.skycanvasstudio.vps-pilot";
pub const SOCKET: &str = "agent-v1.sock";

fn denied() -> io::Error {
    io::Error::new(
        ErrorKind::PermissionDenied,
        "Unverified local MCP executable",
    )
}

#[derive(Clone)]
pub struct Executable {
    path: PathBuf,
    device: u64,
    inode: u64,
}

impl Executable {
    pub fn open(path: &Path) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(denied());
        }
        let path = path.canonicalize()?;
        let metadata = fs::metadata(&path)?;
        let user = geteuid().as_raw();
        if !metadata.is_file()
            || ![0, user].contains(&metadata.uid())
            || metadata.mode() & 0o022 != 0
            || metadata.mode() & 0o111 == 0
        {
            return Err(denied());
        }
        Ok(Self {
            path,
            device: metadata.dev(),
            inode: metadata.ino(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn verify(&self, socket: &impl AsFd) -> io::Result<Peer> {
        let credentials = getsockopt(socket, sockopt::PeerCredentials)?;
        if credentials.uid() != geteuid().as_raw() || credentials.pid() <= 0 {
            return Err(denied());
        }
        // SO_PEERPIDFD binds liveness to the kernel's actual socket peer.
        let peer = Peer {
            pid: credentials.pid(),
            fd: getsockopt(socket, sockopt::PeerPidfd)?,
        };
        let proc_exe = PathBuf::from(format!("/proc/{}/exe", peer.pid));
        let metadata = fs::metadata(&proc_exe)?;
        if !peer.alive()
            || fs::read_link(&proc_exe)? != self.path
            || metadata.dev() != self.device
            || metadata.ino() != self.inode
        {
            return Err(denied());
        }
        Ok(peer)
    }
}

/// An idle request/reply connection should have neither pending data nor EOF.
pub fn idle_socket_usable(socket: &impl AsFd) -> bool {
    let mut descriptor = [PollFd::new(socket.as_fd(), PollFlags::POLLIN)];
    matches!(poll(&mut descriptor, PollTimeout::ZERO), Ok(0))
}

pub struct Peer {
    pub pid: i32,
    fd: OwnedFd,
}

impl Peer {
    pub fn alive(&self) -> bool {
        let mut descriptor = [PollFd::new(self.fd.as_fd(), PollFlags::POLLIN)];
        matches!(poll(&mut descriptor, PollTimeout::ZERO), Ok(0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixStream;

    #[test]
    fn kernel_identity_must_match_the_selected_executable() {
        let (client, server) = UnixStream::pair().unwrap();
        let expected = Executable::open(&std::env::current_exe().unwrap()).unwrap();
        let peer = expected.verify(&client).unwrap();
        assert!(peer.alive());
        assert_eq!(peer.pid as u32, std::process::id());
        assert!(Executable::open(Path::new("/bin/sh"))
            .unwrap()
            .verify(&server)
            .is_err());
    }
}
