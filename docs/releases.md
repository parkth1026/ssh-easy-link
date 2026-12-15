# Verify a download / 校验下载文件

[Releases / 版本列表](https://github.com/parkth1026/ssh-easy-link/releases) · [English README](../README.md) · [简体中文](../README.zh-CN.md)

## Check the file / 核对文件

Get the executable and `SHA256SUMS.txt` from the **same release**. Run the command for your file in the download directory. Compare the full hash to the entry for the exact filename. If it differs, do not run the file.

从**同一版本**下载程序和 `SHA256SUMS.txt`。在下载目录运行对应命令，逐位对照同名文件的校验值。如果不一致，请勿运行程序。

```powershell
# Windows x64
Get-FileHash -Algorithm SHA256 .\ssh-easy-link.exe
```

```bash
# Linux x64
sha256sum ssh-easy-link-linux-x64

# Linux arm64
sha256sum ssh-easy-link-linux-arm64

# macOS Apple Silicon
shasum -a 256 ssh-easy-link-darwin-arm64
```

## Check the build source / 核对构建来源

GitHub CLI can verify the signed build attestation. Replace the filename with your downloaded file. Use the source commit for that release when supplying `--source-digest`.

GitHub CLI 可以验证构建来源证明。请将文件名替换为你下载的文件。使用 `--source-digest` 时，请填写该版本实际构建的源码提交。

**v0.3.0** · The four current executables were built from [9669d43](https://github.com/parkth1026/ssh-easy-link/commit/9669d43d72d948320f483ac646424aa74a603456) by [this build](https://github.com/parkth1026/ssh-easy-link/actions/runs/49460603361). The original [source tag](https://github.com/parkth1026/ssh-easy-link/tree/v0.3.0) points to [e4eee32](https://github.com/parkth1026/ssh-easy-link/commit/e4eee32c2df380d4f8478420268a596e9431abbb). Use the build commit to inspect the source for these binaries.

**v0.3.0** 的四个现有安装包来自提交 `9669d43`。原始标签对应 `e4eee32`。核对这些安装包的源码时，请使用实际构建提交。下列示例仅适用于 v0.3.0。

```bash
gh attestation verify ssh-easy-link.exe --repo parkth1026/ssh-easy-link --source-digest 9669d43d72d948320f483ac646424aa74a603456
```

## Future releases / 后续发布

1. Update the package, lockfile, engine version and changelog together. Test the reviewed source commit before tagging it. 同步更新包版本、锁文件、引擎版本和更新日志。先测试待发布的源码提交。
2. Create a fresh `vMAJOR.MINOR.PATCH` source tag. The [release workflow](../.github/workflows/release.yml) runs on tag push. For manual retries, select the same tag as the workflow ref. 使用全新的源码版本标签触发发布。手动重试时也要选中该标签。
3. The job checks the package version, the Linux x64 program version and the remote tag commit before publication. It creates a new release with four executables and a checksum file. 发布前核对包版本、Linux x64 程序版本和远端标签提交。每版包含四个程序和一份校验清单。
4. Verify the published checksums and attestations. Release immutability applies to future releases. Use a new version for corrections. 发布后复核校验值与构建证明。后续发布启用不可变保护。修正问题请使用新版本。

The separate `skill-v<version>` tags refer to local skill packages. They do not trigger binary releases. 技能打包使用独立的 `skill-v<版本号>` 标签，不触发程序发布。
