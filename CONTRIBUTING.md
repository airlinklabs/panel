# Contribute

Bug reports, translations, documentation and code are welcome.

- **Set up a development copy and run the tests:** [apps/docs/src/content/docs/contributing.md](apps/docs/src/content/docs/contributing.md)
- **Translate:** [apps/docs/src/content/docs/translations.md](apps/docs/src/content/docs/translations.md)
- **Understand the design:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), [docs/DESIGN.md](docs/DESIGN.md)

## Changes to the code

1. For anything larger, open an issue first, so nobody works for nothing.
2. A feature is complete with database, API, rights, interface, translations, tests and documentation. Say openly what is missing.
3. Every request of the API declares who may use it. The tests fail otherwise.
4. Do not copy code from Airlink V1, Pterodactyl, Pelican or their forks.
5. The daemon has [a repository of its own](https://github.com/airlinklabs/daemon). If a change needs both, open a pull request in each and link them.
6. Run the checks from the setup page. A maintainer can start all tests on GitHub under Actions, CI.

By contributing you agree that your work is published under the [MIT licence](LICENSE).

Report security problems [privately](SECURITY.md), not as an issue.
