# AarE Archive

AarE 是一款面向 Windows 的本地多媒体管理器。把照片、音乐和视频放进同一个资料库，可以按文件浏览，也可以把相关内容编成一个可展开的 3D 档案盒。

**[下载 0.1 Alpha · Windows x64](https://github.com/ericzhang12111-cell/AarE-Archive/releases/tag/v0.1.0-alpha.1)**　·　[反馈问题](https://github.com/ericzhang12111-cell/AarE-Archive/issues)

![AarE Archive 的 Fusion 展室预览，使用演示封面](src/lib/style/fusion-dark.webp)

## 开始使用

1. 在发布页下载以 `windows-x64-setup.exe` 结尾的安装程序。运行需要 Microsoft Edge WebView2 和支持 WebGL 2 的图形环境。缺少 WebView2 时安装程序可能需要联网下载运行时。
2. 首次启动选择 Classic 或 Fusion。两种界面共用媒体库，可以在设置中切换。
3. 在档案室点击「＋ 目录」选择自己的媒体文件夹。先用少量文件试用，再逐步加入其他目录。
4. 「单项」按文件查看，「分组」按目录或档案盒浏览。可在展室、网格和列表之间切换。
5. 按 `Ctrl+K` 打开搜索，`Ctrl+,` 进入设置，`Esc` 逐层返回。

## 主要功能

| 工作区 | 用法 |
| --- | --- |
| 档案室 | 从展架取出盒子，旋转检视。部分盒型可分解查看电路板、透明视窗和锁紧件等结构。 |
| 媒体库 | 搜索、精选或批量组盒，管理目录和离线项目。 |
| 看图器 | 连续翻图、裁剪、调色、曲线、放大镜和带框导出。视频支持外挂字幕和续播。 |
| 信号台 | 播放音乐，管理队列、歌词、均衡器和输出设备。 |
| 风格棚 | 调整界面风格、盒型、照明和渲染质量。 |

专辑文件夹里有封面时，默认只播音乐。想让照片随音乐放映，可在「设置 → 常规与缓存 → 播放与动效」中开启「专辑配乐放映」。

## Alpha 测试说明

安装程序未签名，Windows 可能提示发布者未知。请核对发布页及 SHA-256 校验文件。建议保留原始媒体备份，首次测试导出时使用空目录。反馈时请附版本、界面风格、复现步骤及窗口尺寸，避免公开个人路径、照片、曲库和未经检查的日志。

- 展室切到 22 米近景时，选中的档案盒可能超出画面。可切回 43 米展室或使用检视。
- 从网格或列表进检视再退出，会回到展室。直接按 Enter 看图可保留原布局。
- 第一次拆盒时可能短暂显示「准备中」，可以跳过。
- 英文 Classic 界面在小窗口下部分标签可能被截断。

## 从源码构建

使用 Windows x64、Node.js 24、Rust stable MSVC 工具链、Visual Studio C++ 构建工具、Windows SDK 与 WebView2。在项目根目录运行以下命令。

```powershell
npm ci
npm run check
npm run test:stage1
cargo test --manifest-path src-tauri/Cargo.toml --features stage1 --locked
npm run stage1
```

关闭开发窗口后，运行 `npm run bundle:stage1 -- --bundles nsis` 生成安装包，输出目录为 `src-tauri/target/release/bundle/nsis/`。桌面功能依赖 Tauri，单独运行 Vite 无法访问本地媒体库。

## 源码与素材

本次公开源码并提供免费 Alpha 测试版。项目自有部分暂未授予额外的开源许可。第三方组件、字体及素材各自保留其原有权利与许可，详见 [第三方声明](THIRD_PARTY_NOTICES.txt)。

暗房的 16 套 EF 调色查找表（LUT）来源于《明日方舟：终末地》（Arknights: Endfield），相关素材权利归原权利人所有。AarE 是独立项目，与游戏官方无隶属或合作关系。如有权利问题，请通过 [Issues](https://github.com/ericzhang12111-cell/AarE-Archive/issues) 联系，维护者会及时核查并移除相关素材。
