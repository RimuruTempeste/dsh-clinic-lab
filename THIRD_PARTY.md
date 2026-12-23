# 第三方组件

门诊听记为独立仿真项目，未随包分发 DeepSeek Harness 客户端。插件调用本机 DSH 服务，相关接口参考 [DeepSeek Harness 源码](https://github.com/deepseek-ai/deepseek-harness)，见 [上游许可](licenses/dsh-LICENSE.txt)。

| 组件 | 试用包中的文件 |
| --- | --- |
| [Electron 44.11.5](https://github.com/electron/electron/releases/tag/v44.11.5) | 每个 Electron 运行目录内的 LICENSE 与 LICENSES.chromium.html |
| [sherpa-onnx 2.0.4](https://github.com/k2-fsa/sherpa-onnx) | 平台运行目录下的 licenses/sherpa-onnx.txt |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | 平台运行目录下的 licenses/onnxruntime.txt 和 licenses/onnxruntime-ThirdPartyNotices.txt |

Mac 的平台运行目录为 `mac-runtime`，Windows 为 `win-runtime`。两个包均不含模型权重、个人录音或商业医学教材。

语音准备脚本会下载 [SenseVoice](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) 和可选 [CAM++](https://modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common) 的 ONNX 文件。请根据用途核对上游条款。下载地址、固定修订版本与 SHA-256 见 [models.json](runtime/models.json) 和 [speaker.json](runtime/speaker.json)。
