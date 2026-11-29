export interface DnsRecord {
  type: "A" | "AAAA";
  name: string;
  value: string;
  ttl: number;
}
export interface DnsSettings {
  ipv4: string;
  ipv6: string;
  domain: string;
}
export function dnsRecords(
  domains: string[],
  settings: DnsSettings,
): DnsRecord[] {
  return [
    ...new Set(domains.map((v) => v.trim().toLowerCase()).filter(Boolean)),
  ]
    .sort()
    .flatMap((name) => [
      ...(settings.ipv4
        ? [{ type: "A" as const, name, value: settings.ipv4.trim(), ttl: 300 }]
        : []),
      ...(settings.ipv6
        ? [
            {
              type: "AAAA" as const,
              name,
              value: settings.ipv6.trim(),
              ttl: 300,
            },
          ]
        : []),
    ]);
}
export function dnsZone(records: DnsRecord[]) {
  return records
    .map((r) => `${r.name}.\t${r.ttl}\tIN\t${r.type}\t${r.value}`)
    .join("\n");
}
function normalized(value: string) {
  try {
    return value.includes(":") ? new URL(`http://[${value}]/`).hostname : value;
  } catch {
    return value;
  }
}
export function dnsMatches(record: DnsRecord, resolved: string[]) {
  return resolved.some(
    (address) => normalized(address) === normalized(record.value),
  );
}
