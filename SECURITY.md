# Security Policy

## Supported Versions

Security fixes are provided for the latest minor release line of DeepFolio:

| Version | Supported |
| ------- | --------- |
| `2.x`   | Yes       |
| `< 2.0` | No        |

If you are running an older release, please upgrade to the latest `2.x` release before reporting an issue.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Report vulnerabilities privately using GitHub Private Vulnerability Reporting:

- Open a draft advisory at [GitHub Security Advisories](https://github.com/AnotiaWang/deepfolio/security/advisories/new).

When submitting a report, please include as much of the following as possible:

- Affected version / commit and deployment mode (Client Mode vs. Server Mode).
- A clear description of the issue and its potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Any suggested remediation or workaround, if known.

## Scope

Security reports are especially welcome for issues affecting:

- **SSRF**: Server-side request forgery in search, crawling, MCP, model proxy, or other outbound fetch paths. Operators running self-hosted `webrouter` or `firecrawl` instances should enforce network-level egress SSRF restrictions on their crawler service.
- **Authentication & Access Control**: Bypasses or misconfigurations in Server Mode authentication, access tokens, or privileged endpoints.
- **Secret Redaction**: Exposure of API keys, tokens, or credentials in API responses, error messages, logs, or exported artifacts.
- **Client XSS**: Cross-site scripting via rendered Markdown, research reports, generated HTML/UI output, or untrusted external content.

Issues that require intentional misconfiguration, local compromise of the operator's host, or vulnerabilities solely in third-party services outside DeepFolio's control are generally out of scope unless DeepFolio amplifies the risk.

## Response Process

DeepFolio is maintained on a best-effort basis, and we aim to handle security reports promptly:

1. **Acknowledgement**: We will confirm receipt of your advisory report and begin initial triage.
2. **Assessment & Fix**: If the issue is confirmed, we will assess severity, develop a fix, and add regression coverage where appropriate.
3. **Coordinated Disclosure**: We will coordinate with the reporter on fix verification and release timing before publishing a patch and security advisory.
4. **Credit**: Reporters who would like to be credited can note their preference in the advisory.
