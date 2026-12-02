import { expect, test } from "bun:test";
import { nginxRoutes } from "./nginx-routes";

const file = (content: string) => ({
  path: "/etc/nginx/conf.d/site.conf",
  content,
  revision: "test",
  editable: true,
});
test("keeps domains, nested locations and inherited site roots together", () => {
  const routes = nginxRoutes([
    file(`
    # server { ignored }
    server { listen 443 ssl; server_name app.example.com;
      location / { proxy_pass http://127.0.0.1:3000; }
      location /api { proxy_pass http://127.0.0.1:4000; }
    }
    server { server_name site.example.com; root /var/www/site;
      location / { try_files $uri /index.html; }
    }`),
  ]);
  expect(
    routes.map((route) => [route.domains, route.location, route.destination]),
  ).toEqual([
    ["app.example.com", "/", "proxy_pass: http://127.0.0.1:3000"],
    ["app.example.com", "/api", "proxy_pass: http://127.0.0.1:4000"],
    ["site.example.com", "/", "Site files: /var/www/site"],
  ]);
});
test("handles quoted delimiters and refuses incomplete blocks", () => {
  expect(
    nginxRoutes([
      file(
        'server { server_name a.test; location / { return 200 "hello; }"; } }',
      ),
    ])[0].destination,
  ).toBe("return: 200 hello; }");
  expect(
    nginxRoutes([
      file("server { server_name a.test; proxy_pass http://localhost:3000;"),
    ]),
  ).toEqual([]);
});
test("does not interpret upstream members as virtual hosts", () => {
  expect(
    nginxRoutes([file("upstream app { server 127.0.0.1:3000; }")]),
  ).toEqual([]);
});

test("shows ports behind named upstreams across loaded files", () => {
  const routes = nginxRoutes([
    file(
      "upstream backend { server 127.0.0.1:3000; server 127.0.0.1:3001; } server { server_name app.test; location / { proxy_pass http://backend; } }",
    ),
  ]);
  expect(routes[0].destination).toBe(
    "proxy_pass: http://backend → 127.0.0.1:3000, 127.0.0.1:3001",
  );
});
