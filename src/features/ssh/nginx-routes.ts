import type { ProxyFile } from "./proxy-workspace-types";

type Directive = {
  name: string;
  args: string[];
  children: Directive[];
  start: number;
  end: number;
};
export interface NginxRoute {
  file: string;
  start?: number;
  end?: number;
  scheme?: "http" | "https";
  domains: string;
  listen: string;
  location: string;
  destination: string;
}

// Tokenize quoted values and comments before reading blocks, so braces inside
// strings and comments cannot attach a destination to another server.
function directives(source: string): Directive[] {
  const tokens = [
    ...source.matchAll(
      /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#[^\n]*|[{};]|[^\s{};"'#]+/g,
    ),
  ];
  let index = 0;
  function block(nested: boolean): Directive[] {
    const result: Directive[] = [];
    let words: string[] = [];
    let start = 0;
    while (index < tokens.length) {
      const match = tokens[index++];
      const token = match[0];
      if (token.startsWith("#")) continue;
      if (token === "}") {
        if (!nested || words.length) throw Error("Unbalanced configuration");
        return result;
      }
      if (token === ";" || token === "{") {
        if (!words.length) throw Error("Missing directive");
        result.push({
          name: words[0],
          args: words.slice(1),
          children: token === "{" ? block(true) : [],
          start,
          end: tokens[index - 1].index + tokens[index - 1][0].length,
        });
        words = [];
      } else {
        if (!words.length) start = match.index;
        words.push(token.replace(/^(["'])(.*)\1$/s, "$2"));
      }
    }
    if (nested || words.length) throw Error("Incomplete configuration");
    return result;
  }
  return block(false);
}

export function nginxRoutes(files: ProxyFile[]): NginxRoute[] {
  const routes: NginxRoute[] = [];
  const parsed = files.flatMap((file) => {
    try {
      return [{ file, tree: directives(file.content) }];
    } catch {
      return [];
    }
  });
  const upstreams = new Map<string, string[]>();
  function collect(nodes: Directive[]) {
    for (const node of nodes) {
      if (node.name === "upstream")
        upstreams.set(
          node.args[0],
          node.children
            .filter((item) => item.name === "server")
            .map((item) => item.args[0]),
        );
      collect(node.children);
    }
  }
  for (const { tree } of parsed) collect(tree);
  function describeDestination(item: Directive) {
    const value = item.args.join(" ");
    const name = /^(?:[a-z]+:\/\/)?([^/:]+)(?:[/:]|$)/i.exec(value)?.[1];
    const members = name ? upstreams.get(name) : undefined;
    return `${item.name}: ${value}${members?.length ? ` → ${members.join(", ")}` : ""}`;
  }
  for (const { file, tree } of parsed) {
    function servers(nodes: Directive[]) {
      for (const node of nodes) {
        if (node.name !== "server") {
          servers(node.children);
          continue;
        }
        // Upstream server directives have no block and are not virtual hosts.
        if (!node.children.length) continue;
        const values = (name: string) =>
          node.children
            .filter((item) => item.name === name)
            .map((item) => item.args.join(" "));
        const domains =
          values("server_name").join(" · ") || "Default host (no server_name)";
        const listen = values("listen").join(" · ") || "Default listener";
        function destinations(
          items: Directive[],
          location: string,
          inheritedRoot: string,
        ) {
          const root =
            items.find((item) => item.name === "root")?.args.join(" ") ||
            inheritedRoot;
          let found = false;
          for (const item of items) {
            if (
              [
                "proxy_pass",
                "fastcgi_pass",
                "uwsgi_pass",
                "grpc_pass",
                "return",
                "alias",
              ].includes(item.name)
            ) {
              routes.push({
                file: file.path,
                start: node.start,
                end: node.end,
                domains,
                listen,
                location,
                destination: describeDestination(item),
              });
              found = true;
            }
            if (item.name === "location") {
              destinations(item.children, item.args.join(" "), root);
              found = true;
            }
          }
          if (!found)
            routes.push({
              file: file.path,
              start: node.start,
              end: node.end,
              domains,
              listen,
              location,
              destination: root
                ? `Site files: ${root}`
                : "Destination not resolved — inspect includes/config",
            });
        }
        destinations(node.children, "/ (server default)", "");
      }
    }
    servers(tree);
  }
  return routes;
}
