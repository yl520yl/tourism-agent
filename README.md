# 昆明文旅评论智能分析系统

基于大语言模型与多智能体协作的评论分析系统：输入一句自然语言问题，系统自己决定查哪些数据、
跑几个节点，最后给出带数字依据和原文证据的结论。

课程作业项目，三个人的模块合并在此仓库。**所有指标都不依赖人工标注**，详见 `docs/`。

---

## 一、5 分钟跑起来

```powershell
conda activate kunming-tourism
cd "D:\人工智能及安全大作业\kunming-tourism"

python -c "from tourmind import llm; print(llm.model_name(), llm.is_live())"   # 确认模型已接通
python -m cli.main demo                # 跑 5 类问法 + 1 个越界问题
python -m cli.main serve               # 起 Web 工作台 http://127.0.0.1:8000
python -m pytest -q                    # 44 个测试，1~2 秒
```

## 二、命令表

| 命令 | 作用 | 花不花额度 |
|---|---|---|
| `python -m cli.main demo` | 一条命跑测试问句，打印意图/计划/轨迹/答案 | 会（结果走缓存，重复跑基本不花） |
| `python -m cli.main demo --q "石林最近的负面评论变多没"` | 只跑一个问题 | 会 |
| `python -m cli.main serve` | Web 工作台（SSE 流式回答；v3 起界面不再展示执行轨迹，`runs` 仍可回放） | 会 |
| `python -m cli.main eval` | 零人工评测：探针集 + 公开标签 | 首次会，之后走缓存 |
| `python -m cli.main exp` | 实验二 + 实验三，刷新报告 | 会 |
| `python -m cli.main cache` | 看缓存条目与命中率 | 不会 |
| `python -m cli.main runs` | 列出历史运行（答辩回放），`--id` 看单条轨迹 | 不会 |
| `python -m cli.main report` | 从 `results/*_latest.json` 重新生成 `docs/03_实验报告.md` | 不会 |
| `python -m cli.main build-data` | 从原始语料重建三张表 | 不会 |

## 三、目录（按依赖方向从下往上读）

```
contracts/      enums / review / workflow / node_payloads / events    契约层，不依赖任何包
config/         settings.py          所有可调参数的唯一出口
core/           llm.py               模型客户端唯一实例 + token 记账
data_layer/     loaders.py           读三张表 + 行→Review 转换
                repository.py        Repository 接口 + CsvRepository（换库只改这里）
data/                                 kunming_reviews.csv / aspects_baseline.csv / objects.csv / raw/

absa/                                 ★ 任务一：方面级情感分析
  prompts.py                          提示词（改完必须升 PROMPT_VERSION）
  rules.py                            分句 / 词表 / 极性（含否定）
  detector.py                         LLM 抽取 + 枚举校验 + 规则降级
  cache.py                            SQLite 缓存（键含 prompt/规则版本）
  service.py                          analyze_reviews：批处理 + 缓存 + 并发
  metrics.py                          P/R/F1 / 情感 acc / 证据命中

workflow/                             ★ 任务二：LangGraph 多智能体
  state.py                            AgentState（findings/warnings/trace 累加）
  planner.py                          supervisor：意图 + 计划 + 规则补位 + 纠偏
  routing.py                          按 plan + trace 跳转（防回跳死循环）
  nodes/                              sentiment / issue / trend / decision / review / compose
  graph.py                            build_graph(disable=...) 装配
  entry.py                            run_tourism_analysis(query) 对外唯一入口
  tracing.py                          每次运行落 cache/runs/{run_id}.json（可回放）

serving/                              Web 服务
  app.py                              FastAPI 工厂 + 静态资源
  routers/                            chat（SSE）/ overview / health
  sse.py                              事件编码 + [DONE]
  bridge.py                           LangGraph → SSE（主链路）
  baseline.py                         单模型工具循环（实验二对照组，独立实现）
web/                                  index.html + assets/app.css + assets/app.js

cli/             main.py              统一入口：demo / eval / exp / serve / runs / report / build-data / cache
eval/            probe_set / public_overall / error_analysis / consensus / conflict_pool（零人工评测）
experiments/     datasets / metrics / runner / exp5_cost_latency / report（口径唯一 + 结果落 results/*.json）
tests/           47 个 pytest（契约 / 规则 / 节点 / 路由 / 事件 / 指标含 kappa）
docs/            01 架构说明、03 实验报告（自动生成）、05 答辩演示脚本、06 接口交接、评测体系
results/         每次实验的 json 快照（含模型名 / 版本 / 时间戳）
cache/           absa.sqlite（ABSA 缓存）+ runs/（每次问答的轨迹）
legacy           tourmind/ 兼容层（3 行转发，旧 import 仍可用，见 docs/01_架构说明.md 第七节）
```

## 四、两条链路（实验二的对照组）

```
serving/bridge.py     LangGraph 固定图：supervisor → 专家节点 → review → compose
serving/baseline.py   单模型工具循环：模型自己决定调几次工具
```

切换方式：`$env:WEB_MODE='baseline'; python -m cli.main serve`（默认 `graph`）。

## 五、指标从哪来（不自己夸自己）

| 指标 | 真值来源 | 文档 |
|---|---|---|
| 方面抽取 P/R/F1 | **构造式探针集**（200 条，标签由构造过程给出） | `docs/评测体系_探针集.md` |
| 极性准确率 / 证据命中 | 同上 | 同上 |
| 整体情感准确率 | **ChnSentiCorp 自带的人工 label**（外部标注，非本项目合成） | `docs/评测体系_公开标签.md` |
| 多智能体 vs 单模型 | 同一批问题跑两条链路，自动比对 | `docs/实验二_单模型vs多智能体.md` |
| 节点消融 | 摘节点重跑，看要素完整率掉在哪 | `docs/实验三_节点消融.md` |

## 六、数据来源必须说清

- 评论文本：**真实**（携程酒店点评公开语料 ChnSentiCorp，7,766 条，清洗后 6,857 条）
- 对象归属 / 时间 / 星级：**规则生成的合成字段**，不是真实商户
- 因此本项目的一切结论都是"方法可行"的证明，不是"昆明某片区真实舆情"的结论
- 详见 `docs/数据字典`（`data/data_dictionary.md`）

## 七、已知限制

1. 在线抽样只分析 8 条评论做 ABSA，全量分析需离线跑批（受免费额度限制未跑满）
2. `排队` 方面在语料里样本极少，该方面指标不可信
3. 探针集是构造句，比真实点评干净，指标偏乐观
4. 一轮一图，没有多轮追问与并行扇出