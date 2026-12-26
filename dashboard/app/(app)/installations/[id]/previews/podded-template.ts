// The podded.yaml offered on the Previews page (docs/specs/previews.md §7.1), for a developer to copy
// to the root of their repository and adapt. Commands run in the preview, under its role's rules.

export const PODDED_YAML_TEMPLATE = `preview:
  setup:                 # optional, 0 to 20 commands, run in order
    - npm ci
    - npm run db:migrate
    - npm run db:seed
  start: npm start       # required: must keep running
  port: 3000             # required: 1024 to 65535, not 2222, 5432 or 8081
  healthcheck: /health   # optional, default /
  postgres: true         # optional, default false: needs the postgres tool in the role
`;
