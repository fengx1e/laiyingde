# 官网安装包发布

在 [GitHub Releases](https://github.com/fengx1e/laiyingde/releases) 创建草稿，上传文件并发布为最新正式版。标签使用 vX.Y.Z，每个包的文件名包含该端的真实版本号。

- 手机包用 LaiYingDe-Android-X.Y.Z.apk
- 小米手表通用包用 LaiYingDe-Vela-X.Y.Z.rpk
- 安卓智能表包（可选）用 LaiYingDe-Android-Watch-X.Y.Z.apk

手机包不要加 `-b<构建号>` 之类的后缀。应用内更新只认 `LaiYingDe-Android-X.Y.Z.apk`，同步工作流遇到带后缀的手机包会直接报错。同一版本需要重新打包时，递增版本号发新版本。0.6.1 的 `-b33.apk` 是唯一保留的例外。

手机和 Vela 包必传，各端版本号可以不同。每种只上传一个，保留其他平台附件不影响同步。发版前仍需完成签名及兼容性检查。流程校验的是 GitHub 提供的文件 SHA-256，不负责构建和签名。

如果本次没有安卓智能表 APK，流程会按官网上的 GitHub 备用链接和 SHA-256 找回上次验证通过的智能表包，复制到本次 CNB 发布中。官网继续显示原来的手表版本和 GitHub 备用地址，国内链接指向本次发布。核对失败会停止同步。

## 国内下载与旧版兼容

[同步工作流](https://github.com/fengx1e/laiyingde/actions/workflows/sync-downloads.yml) 读取 GitHub 最新正式版。为保证已安装的旧版继续更新，先同步到 [原下载仓库](https://cnb.cool/laiyingde/downloads/-/releases)，再同步到 [新下载仓库](https://cnb.cool/fengxie-apps/laiyingde/-/releases)。两个仓库使用相同标签、文件名和内容，上传时禁止覆盖，回读文件并核对大小和 SHA-256。两边完整安装包全部校验通过后才更新 gh-pages 主页的下载地址、版本、文件名、大小和摘要。手表的 GitHub 备用地址保留原版本来源。

后续步骤为最近最多三个兼容基包生成并验证增量包，同样双发。最后只读比对两仓库历史版本、附件和 GitHub 最新包。任一步骤失败可重跑。保留全部历史下载，不自动删除。若某次增量包同步失败，完整包仍可下载。

手动运行默认勾选 preview_only，只测试与核对。需要实际补发时在 main 上取消勾选。定时任务和正式发布事件会执行同步。主页 fengxie.top 的聚合下载按钮固定在具体版本，更新后需同步维护私有主页仓库。

## 排查

- 若上传较晚或使用 GitHub Actions 内置令牌发版，工作流可能没有立即运行。每天北京时间 08:23、20:23 定时补查最新正式版。也可在 Actions 里选择 Run workflow，在 main 上立即重试。
- 文件缺失或有多个候选时，检查最新正式版的文件名。若同名附件内容不同，请发新版本。CNB 上传中断后重试会跳过已存在的附件，并再次核验。
- 若鉴权失败，在 CNB 新建仅有 repo-release:rw 的单仓库访问令牌。fengxie-apps/laiyingde 对应 CNB_APPS_RELEASE_TOKEN，laiyingde/downloads 对应 CNB_RELEASE_TOKEN。仅在 GitHub Actions Secrets 更新对应项。不要将令牌提交到 Git。
- 若官网布局调整，请保留 data-file、data-fallback、data-version、data-size 和 data-sha256 标记。每个字段的出现次数会在上传前校验。Pages 继续使用 gh-pages 分支根目录。
- 测试命令为 python3 scripts/test_sync_release.py，测试不会上传或修改线上文件。
