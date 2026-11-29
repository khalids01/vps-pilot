//! Server Info and copyable DNS intent, separate from proxy/TLS verification.
use super::*;
use serde::{Deserialize, Serialize};
const KEY: &str = "server-dns-settings-v1";
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DnsSettings {
    ipv4: String,
    ipv6: String,
    domain: String,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document {
    version: u8,
    servers: HashMap<String, DnsSettings>,
}
fn validate(value: &str) -> Result<(), String> {
    if value.len() > 128000 {
        return Err("DNS settings limit exceeded.".into());
    }
    let doc: Document = serde_json::from_str(value)
        .map_err(|_| "Invalid DNS settings. Existing data was preserved.")?;
    if doc.version != 1 || doc.servers.len() > 500 {
        return Err("Unsupported DNS settings version or server count.".into());
    }
    for (id, item) in doc.servers {
        if Uuid::parse_str(&id).is_err()
            || (!item.ipv4.is_empty() && item.ipv4.parse::<std::net::Ipv4Addr>().is_err())
            || (!item.ipv6.is_empty() && item.ipv6.parse::<std::net::Ipv6Addr>().is_err())
            || !super::app_deploy::valid_domain(&item.domain)
        {
            return Err(
                "Enter valid IPv4/IPv6 addresses and a domain without a scheme or path.".into(),
            );
        }
    }
    Ok(())
}
#[tauri::command]
pub fn ssh_dns_settings_load(
    db: tauri::State<'_, Arc<crate::database::LocalDatabase>>,
) -> Result<String, String> {
    let value = db.import(KEY, "{\"version\":1,\"servers\":{}}")?;
    validate(&value)?;
    Ok(value)
}
#[tauri::command]
pub fn ssh_dns_settings_save(
    db: tauri::State<'_, Arc<crate::database::LocalDatabase>>,
    expected: String,
    value: String,
) -> Result<(), String> {
    validate(&value)?;
    db.compare_and_swap(KEY, &expected, &value)
}
#[tauri::command]
pub async fn ssh_server_info(
    service: tauri::State<'_, SshService>,
    profile_id: String,
    profile_revision: String,
    connection_id: String,
    domain: Option<String>,
) -> Result<serde_json::Value, String> {
    let domain = domain.unwrap_or_default();
    if !super::app_deploy::valid_domain(&domain) {
        return Err("Enter a valid domain.".into());
    }
    if service.profile(&profile_id)?.revision != profile_revision {
        return Err("Server changed. Refresh Server Info.".into());
    }
    let runtime = service.runtime.lock().await;
    if runtime.connection_ids.get(&profile_id) != Some(&connection_id) {
        return Err("Connection changed. Refresh Server Info.".into());
    }
    // Only validated, non-secret hostname metadata is passed as an argument.
    let command = format!(
        "/usr/bin/python3 -I -S -c {} {}",
        super::docker::quoted(include_str!("server_info.py")),
        super::docker::quoted(&serde_json::json!({"domain":domain}).to_string())
    );
    let text = super::services::collect(&runtime, &profile_id, &command).await?;
    serde_json::from_str(&text).map_err(|_| "Invalid Server Info response.".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dns_settings_are_typed_versioned_and_reject_extra_fields() {
        let id = Uuid::new_v4().to_string();
        let mut value = serde_json::json!({"version":1,"servers":{id:{"ipv4":"192.0.2.3","ipv6":"2001:db8::3","domain":"app.example.com"}}});
        assert!(validate(&value.to_string()).is_ok());
        value["version"] = serde_json::json!(2);
        assert!(validate(&value.to_string()).is_err());
        assert!(validate("{broken}").is_err());
    }
}
