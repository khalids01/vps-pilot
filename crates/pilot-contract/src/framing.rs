use std::io::{self, ErrorKind};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::time::timeout;

const FRAME_TIMEOUT: Duration = Duration::from_secs(3);

pub async fn read_frame(
    reader: &mut (impl AsyncRead + Unpin),
    limit: usize,
) -> io::Result<Vec<u8>> {
    timeout(FRAME_TIMEOUT, async {
        let len = reader.read_u32().await? as usize;
        if !(1..=limit).contains(&len) {
            return Err(io::Error::new(
                ErrorKind::InvalidData,
                "Invalid frame length",
            ));
        }
        let mut bytes = vec![0; len];
        reader.read_exact(&mut bytes).await?;
        Ok(bytes)
    })
    .await
    .map_err(|_| io::Error::new(ErrorKind::TimedOut, "Receive timed out"))?
}

pub async fn write_frame(
    writer: &mut (impl AsyncWrite + Unpin),
    bytes: &[u8],
    limit: usize,
) -> io::Result<()> {
    if !(1..=limit.min(u32::MAX as usize)).contains(&bytes.len()) {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "Invalid frame length",
        ));
    }
    timeout(FRAME_TIMEOUT, async {
        writer.write_u32(bytes.len() as u32).await?;
        writer.write_all(bytes).await?;
        writer.flush().await
    })
    .await
    .map_err(|_| io::Error::new(ErrorKind::TimedOut, "Send timed out"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn rejects_oversized_prefix_without_waiting_for_body() {
        let mut prefix = &u32::MAX.to_be_bytes()[..];
        assert_eq!(
            read_frame(&mut prefix, 8192).await.unwrap_err().kind(),
            ErrorKind::InvalidData
        );
    }

    #[tokio::test]
    async fn round_trip_and_reject_truncated_body() {
        let mut bytes = Vec::new();
        write_frame(&mut bytes, b"valid", 5).await.unwrap();
        assert_eq!(read_frame(&mut &bytes[..], 5).await.unwrap(), b"valid");
        assert_eq!(
            read_frame(&mut &bytes[..8], 5).await.unwrap_err().kind(),
            ErrorKind::UnexpectedEof
        );
    }
}
