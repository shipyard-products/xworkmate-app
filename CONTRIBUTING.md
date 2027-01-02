# Contributing to XWorkmate | 贡献指南

欢迎通过 [GitHub Issues](https://github.com/shipyard-products/xworkmate-app/issues) 报告问题或提出建议，也可以提交 Pull Request。

## 开发 | Development

```bash
git clone https://github.com/shipyard-products/xworkmate-app.git
cd xworkmate-app
flutter pub get
flutter analyze
flutter test
flutter run -d macos

cd dsh-distro && pnpm install && pnpm run build && pnpm run test && pnpm run verify:distro
```

构建 `dsh-distro` 需要 Node.js 24+ 和 pnpm。

## 提交更改 | Submitting changes

- 创建独立分支，保持每次 Pull Request 聚焦于一个问题，并以 `main` 为目标分支。
- 在 Pull Request 中说明改动内容以及所做的验证。修改 Flutter 界面时，请添加或更新相应的 widget 测试；修改核心业务流程时，请添加或更新集成测试，详见 [agent.md](./agent.md)。
- 用户可见的改动请记录到 [CHANGELOG.md](./CHANGELOG.md) 的 Unreleased 部分。
- 不要提交密钥、凭据或其他敏感信息，详见 [安全开发规则](./docs/security/secure-development-rules.md)。
- 保留上游和第三方组件的许可证及声明。

Unless you explicitly state otherwise, contributions intentionally submitted for inclusion in this project are licensed under the [Apache License 2.0](./LICENSE), as described in section 5 of that license.

安全漏洞请按 [SECURITY.md](./SECURITY.md) 处理。
