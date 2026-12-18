# Legal and licensing overview

> This is a plain-language summary, not legal advice. The operative license is
> [LICENSE](LICENSE) (MIT). Nothing in this file adds restrictions to that license.

**Last updated: 2026-12-14** · **Project:** [Gistory](https://github.com/dhaupin/gistory)

## License

Gistory is released under the MIT License. In plain terms, you may use, copy,
modify, merge, publish, distribute, sublicense, and sell copies of the software,
provided that the copyright notice and permission notice travel with copies or
substantial portions. The software is provided "as is", without warranty.

The app, relay, sync engine, service worker, and test battery are all covered by
that license. The prompts you write with Gistory are yours; the license covers
the software, not your content.

## Copyright and contributions

Copyright (c) 2026 dhaupin. Contributions are accepted under the same MIT
terms; contributors keep copyright in their work and grant the project a
non-exclusive, worldwide, royalty-free license to distribute it as part of
Gistory. There is no separate contributor license agreement to sign.

## Project name and trademarks

"Gistory" is the name of this project. No trademark registration is claimed. The MIT
license grants copyright permissions, not trademark rights. Forks and
derivatives are welcome, but should not present themselves as the official
Gistory service or imply endorsement by the maintainers. "Built with Gistory"
is fine with attribution.

Gistory is independent of OpenAI, Anthropic, Cloudflare, and every other
commercial provider. A mention of a provider describes compatibility or
deployment, not affiliation or endorsement.

## Security and data handling

Gistory encrypts prompt content on the device before optional sync uploads it.
The relay stores ciphertext and operational metadata, not the passphrase or a
content key. This is a design property, not a warranty: no software is free of
defects, and a compromised device, browser extension, or unlocked screen sees
plaintext.

There is no passphrase reset. A lost passphrase means the synced data cannot be
decrypted by anyone. Keep a local export.

One-time-secret claims record the claim time, IP address, country, and user
agent so the creator gets a receipt. The relay cannot read the payload. See the
[privacy policy](https://gistory.creadev.org/privacy/) and [security page](https://gistory.creadev.org/security/)
for the exact stored/never-stored boundary.

If you deploy Gistory for other people, you are responsible for the legal and
regulatory obligations that apply to your deployment, including privacy,
data-protection, and content rules. The project does not provide a compliance
certification or a data-processing agreement.

## Export compliance

Gistory uses encryption. You are responsible for complying with export-control
and sanctions laws that apply to you, and for checking whether encryption
restrictions apply in your jurisdiction.

## Warranty and liability

The software is provided "as is", without warranty of any kind, express or
implied, including merchantability, fitness for a particular purpose, and
non-infringement. To the maximum extent permitted by law, the authors and
contributors are not liable for any claim, damages, or other liability arising
from the software or its use. The full text in [LICENSE](LICENSE) controls.

## Contact

Questions about licensing can be raised as an issue on the
[source repository](https://github.com/dhaupin/gistory). Security reports follow
the private process in [SECURITY.md](SECURITY.md), not a public issue.

## History

An earlier revision of this file described a source-available model with
commercial restrictions. That description did not match `LICENSE` or
`package.json`, and it was not the license the project shipped under. This
revision replaces it with the MIT terms the repository and npm package actually
use.
