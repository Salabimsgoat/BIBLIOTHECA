# Contributing

Obrigado por querer melhorar a Bibliotheca.

## Development

```bash
npm install
npm run dev
```

Before opening a PR:

```bash
npm run typecheck
npm test
npm run build
```

## Guidelines

- Keep the demo **self-contained** — no required backend or secrets.
- Prefer small, focused PRs (motion fix, cover tweak, docs, etc.).
- Match existing TypeScript style: strict types, `import type` for types-only imports.
- Avoid adding heavy dependencies unless the animation clearly needs them.
- Mock brief copy should stay fictional and fun — no real personal data.

## Architecture notes

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for how the engine, covers, and overlay fit together.

## Issues

Bug reports and feature ideas welcome at
[GitHub Issues](https://github.com/adhyaay-karnwal/bookshelf-animation/issues).
