use nix::unistd::geteuid;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind};
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use tokio::net::{UnixListener, UnixStream};

const DIRECTORY: &str = "com.skycanvasstudio.vps-pilot";
const SOCKET: &str = "agent-v1.sock";

pub(super) struct Endpoint {
    pub listener: UnixListener,
    path: PathBuf,
    device: u64,
    inode: u64,
    _ownership: File,
}

fn denied() -> io::Error {
    io::Error::new(ErrorKind::PermissionDenied, "Unsafe local MCP runtime path")
}

fn owner_only(metadata: &fs::Metadata) -> bool {
    metadata.uid() == geteuid().as_raw() && metadata.mode() & 0o777 == 0o700
}

impl Endpoint {
    pub async fn bind(runtime: &Path) -> io::Result<Self> {
        if !runtime.is_absolute()
            || runtime.canonicalize()? != runtime
            || !fs::symlink_metadata(runtime)
                .is_ok_and(|metadata| metadata.is_dir() && owner_only(&metadata))
        {
            return Err(denied());
        }
        let directory = runtime.join(DIRECTORY);
        match fs::DirBuilder::new().mode(0o700).create(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        if !fs::symlink_metadata(&directory)
            .is_ok_and(|metadata| metadata.is_dir() && owner_only(&metadata))
        {
            return Err(denied());
        }
        let ownership = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_NONBLOCK)
            .open(directory.join("owner.lock"))?;
        let metadata = ownership.metadata()?;
        if !metadata.is_file()
            || metadata.uid() != geteuid().as_raw()
            || metadata.mode() & 0o777 != 0o600
        {
            return Err(denied());
        }
        ownership.try_lock().map_err(io::Error::from)?;
        let path = directory.join(SOCKET);
        match fs::symlink_metadata(&path) {
            Ok(metadata) => {
                if !metadata.file_type().is_socket() || metadata.uid() != geteuid().as_raw() {
                    return Err(denied());
                }
                // An older live listener may not participate in the owner lock.
                match tokio::time::timeout(
                    std::time::Duration::from_millis(250),
                    UnixStream::connect(&path),
                )
                .await
                {
                    Ok(Err(error)) if error.kind() == ErrorKind::ConnectionRefused => {
                        fs::remove_file(&path)?
                    }
                    _ => {
                        return Err(io::Error::new(
                            ErrorKind::AddrInUse,
                            "Local MCP socket is in use",
                        ))
                    }
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        let listener = UnixListener::bind(&path)?;
        let metadata = fs::symlink_metadata(&path)?;
        let endpoint = Self {
            listener,
            path,
            device: metadata.dev(),
            inode: metadata.ino(),
            _ownership: ownership,
        };
        fs::set_permissions(&endpoint.path, fs::Permissions::from_mode(0o600))?;
        Ok(endpoint)
    }
}

impl Drop for Endpoint {
    fn drop(&mut self) {
        if fs::symlink_metadata(&self.path).is_ok_and(|metadata| {
            metadata.file_type().is_socket()
                && metadata.dev() == self.device
                && metadata.ino() == self.inode
        }) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub(super) fn same_user(stream: &UnixStream) -> io::Result<i32> {
    let peer = stream.peer_cred()?;
    if peer.uid() != geteuid().as_raw() {
        return Err(denied());
    }
    peer.pid().filter(|pid| *pid > 0).ok_or_else(denied)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[tokio::test]
    async fn private_socket_and_single_owner() {
        let runtime = tempfile::tempdir().unwrap();
        fs::set_permissions(runtime.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let endpoint = Endpoint::bind(runtime.path()).await.unwrap();
        let path = endpoint.path.clone();
        assert_eq!(fs::symlink_metadata(&path).unwrap().mode() & 0o777, 0o600);
        assert!(Endpoint::bind(runtime.path()).await.is_err());
        let client = UnixStream::connect(&path).await.unwrap();
        let (peer, _) = endpoint.listener.accept().await.unwrap();
        assert_eq!(same_user(&peer).unwrap() as u32, std::process::id());
        drop(client);
        drop(endpoint);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn rejects_unsafe_paths_and_recovers_owned_stale_socket() {
        let runtime = tempfile::tempdir().unwrap();
        fs::set_permissions(runtime.path(), fs::Permissions::from_mode(0o755)).unwrap();
        assert!(Endpoint::bind(runtime.path()).await.is_err());
        fs::set_permissions(runtime.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let directory = runtime.path().join(DIRECTORY);
        symlink(runtime.path(), &directory).unwrap();
        assert!(Endpoint::bind(runtime.path()).await.is_err());
        fs::remove_file(&directory).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&directory)
            .unwrap();
        let path = directory.join(SOCKET);
        File::create(&path).unwrap();
        assert!(Endpoint::bind(runtime.path()).await.is_err());
        assert!(path.is_file());
        fs::remove_file(&path).unwrap();
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        assert!(Endpoint::bind(runtime.path()).await.is_err());
        drop(listener);
        assert!(Endpoint::bind(runtime.path()).await.is_ok());
    }
}
