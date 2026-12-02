# Running this project on Replit

This is the existing iNet Technologies marketing website, built with React,
TypeScript, Vite and Tailwind CSS. Its original layout and stack are unchanged.

## Development

Use the **Run** button to start the `Start application` workflow, which runs
`npm run dev:client`. Vite listens on `0.0.0.0:5000` and accepts Replit's
preview hostnames.

Dependencies are managed with npm and `package-lock.json`. The imported Vite
and Express dependencies were updated to compatible releases because the
package security policy blocked older versions.

## Checks and builds

- `npm run check`: TypeScript checks.
- `npm run build`: builds the client, prerenders the site routes and sitemap
  into `dist/public`, and bundles the Express server into `dist/index.cjs`.
- `npm start`: runs the built Express server.

The Express code is a backend scaffold; the current website runs with Vite
alone and does not require a database or additional secrets. Do not run
`npm run db:push` unless database-backed functionality is intentionally added.

Lead forms currently open the visitor's email application with a prefilled
message. They do not send or save submissions on the server.
