# Waxgadget

Waxgadget is a small web tool for the [WAX](https://wax.io) blockchain. It finds the accounts that hold
or stake NFTs of given AtomicAssets templates and produces a **weighted list of accounts** from them,
for example for raffles, airdrops or allocating quotas based on how many NFTs of a collection an account owns.

## Features

- **Four sources**, freely combinable:
  - **wombatmaster**: NFTs staked in the Wombat Dungeon Master contract
  - **waxdaofarmer**: NFTs staked in custodial WaxDAO farms
  - **pepperstake**: NFTs still staked in the pepperstake contract (no longer active, but it still holds staked assets)
  - **wax account**: NFTs held directly in any account
- **Multiplier per template**, so rarer templates can count more
- **Excluded accounts**, for example team or market accounts
- **Selectable API endpoints** for WAX and AtomicAssets (public endpoints of the WAX block producers), checked
  automatically on start: only working endpoints can be selected, sorted by response time, and an offline default is
  replaced by the fastest working endpoint
- **Robust queries**: requests time out after 15 seconds, failed requests are retried, and retries and
  errors are shown in the status bar
- **Abort** a running query at any time, for example when the selected endpoint doesn't respond
- **Copy** the result to the clipboard with one click

## Usage

1. Select one or more sources.
2. Enter the template list: one template per line, optionally followed by a multiplier (default: 1).

   ```text
   123456 3
   234567
   345678 2
   ```

3. Optionally, under _optional settings_, enter accounts to exclude (comma separated) and choose the API endpoints.
   Endpoints that are offline are greyed out; **Check again** repeats the check.
4. Click **Submit**. While the queries run, the button turns into **Abort**.

Invalid lines in the template list, such as a non-numeric template id, a multiplier below 1 or duplicate
templates, are reported with their line number before anything is queried.

### Result

The result contains one line per entry: each account appears once per matching NFT, multiplied by that
template's multiplier. With the template list above, an account holding two NFTs of `123456` and one of
`234567` appears 2 × 3 + 1 × 1 = **7 times**.

```text
alice.wam
alice.wam
bob12.wam
...
```

The list can be used directly as input for a raffle, where each line is one ticket.

> [!IMPORTANT]
> If an API keeps failing after all retries, or the run is aborted, the result is incomplete. In that case,
> the tool deliberately shows **no result** or reports an error in the status bar. Don't use a list
> from a run that reported an error.

## How it works

| Source           | Steps                                                                                                                                                                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **wombatmaster** | Load all transfers of the templates to `wombatmaster` from the AtomicAssets API. Then check, for every sender, the `staked` table of the contract to see which of these assets are still staked.                                                |
| **waxdaofarmer** | Load the list of WaxDAO farms and skip non-custodial farms, whose NFTs remain in the owner's account and are counted by the _wax account_ source. Then load the transfers to `waxdaofarmer` and check the `stakebackup` table for every sender. |
| **pepperstake**  | Load the transfers of the templates to `pepperstake`, then check the `stakedassets` table of every sender. Assets waiting in the unstake queue are not counted.                                                                                 |
| **wax account**  | Load all assets of the templates that aren't burned, with their current owner, from the AtomicAssets API.                                                                                                                                       |

The contract accounts `wombatmaster`, `waxdaofarmer` and `pepperstake` themselves are always excluded.

## Development

Requirements: [Node.js](https://nodejs.org) 20.19+ or 22.12+.

```bash
npm install
npm run dev
```

| Command                | Description                                        |
| ---------------------- | -------------------------------------------------- |
| `npm run dev`          | Start the development server with hot reload       |
| `npm run build`        | Type check and build for production into `dist/`   |
| `npm run preview`      | Serve the production build locally                 |
| `npm run lint`         | Run ESLint                                         |
| `npm run typecheck`    | Run the TypeScript compiler without emitting files |
| `npm run format`       | Format the sources with Prettier                   |
| `npm run format:check` | Check the formatting without changing files        |

Built with Vite, React, TypeScript and Tailwind CSS. The main logic lives in
[`src/pages/Staked/Staked.tsx`](src/pages/Staked/Staked.tsx), the helper for WAX table queries in
[`src/libs/eosio.js`](src/libs/eosio.js) and the list of API endpoints in
[`src/data/endpoints.json`](src/data/endpoints.json).

## Contributing

Contributions are welcome. Please fork the repository and open a pull request against `main`.

- Branch names: `bugfix/…`, `feature/…`, `docs/…`, `chore/…`
- Commit messages and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org)
  (`fix: …`, `feat: …`, `docs: …`). Pull requests are squash-merged, so the pull request title becomes the commit message.

## Releases

Versions follow [Semantic Versioning](https://semver.org). Releases, tags and the [changelog](CHANGELOG.md)
are created automatically by [release-please](https://github.com/googleapis/release-please) from the commit
messages on `main`.

## License

Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
