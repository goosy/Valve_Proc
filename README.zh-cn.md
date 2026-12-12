# Valve_Proc

电动阀门执行机构功能块 Valve_Proc（标题 `Electric valve actuator, optional position feedback`），按状态机实现，供 S7_SCL_Gen 的 valve 转换器使用。

## 文件

| 文件 | 说明 |
|---|---|
| `Valve_Proc(step7).scl` | Step 7（S7-300/400） |
| `Valve_Proc(portal).scl` | TIA Portal（S7-1200/1500） |
| `Valve_Proc(pcs7).scl` | PCS7，与 step7 版接口、代码相同，只多了属性（`S7_m_c`、`S7_shortcut`、`S7_dynamic` 等） |
| `Valve_DP(step7).scl` | 旧的 PROFIBUS DP 阀门 Step 7 块，不是状态机，不在测试工具范围内 |
| `valve_state.schematex` | 阀门的状态机 |
| `valve_state.drawio` | 状态机的图 |
| `tools/` | 测试工具（Deno 脚本）和阀门模拟器 `Valve_EMLT(step7\|portal).scl` |
| `s7pro/` | PLC 内测试用的 S7 工程和导入文件 |

状态机的唯一依据是 `valve_state.schematex`，语法和规则见它的文件头。三个 SCL 文件和 drawio 图都按它实现；修改状态机后，用 `deno task check` 检查 SCL。

## 状态机要点

- 一个状态机覆盖所有阀门，不论有没有限位开关、有没有阀位反馈。
  - `CP_wired`、`OP_wired`（默认 TRUE）表示是否接了限位开关。没接时，阀位在 `FT_zone` 以内即视为到达该端。
  - 既没有限位开关、阀位也无效时，动作到 `action_time` 后进入 UNKNOWN。
- 状态保存在静态变量 `state` 中：UNKNOWN 0、STOPED 1、CLOSED 2、OPENED 4、STOPPING 8、CLOSING 16、OPENING 32、POSITIONING 64。没有状态输出。
- 凡不是停在限位开关上的动作结束，都经过 STOPPING，输出 `stop_action` 持续 `signal_time`。这包括到达目标、越过目标、无响应、`action_time` 到时和阀门故障。因此线圈自保持的阀门定位到目标时也能停下。
- 每个周期先执行前序（Prologue），再至多一个转换，最后执行后序（Epilogue），两者都以赋值的形式写在 `valve_state.schematex` 的文件头里。前序计算信号、过滤命令，后序清零命令。
- 命令在前序中过滤：blocked 时丢弃全部命令；无法执行的命令被丢弃（全开时的开、全关时的关、阀位无效或已在目标区内时的定位）；剩下的命令按停止、开、关、定位的顺序只保留第一个。
- 动作结果用 `action_success`、`action_error` 两个标志表示：
  - 接受命令时两者都清零；
  - 两者都为 FALSE 表示无法判断；
  - 阀门被阻止（就地或阀门故障）时两者都为 FALSE：前序将它们随命令一起清零，被阻止时结束的停止不作判定。
- 就地立即取消动作。就地时处于中间位置的阀门为 UNKNOWN：它可能正被就地操作，本块无法区分停止和动作。因此 UNKNOWN 表示本块不知道阀门处于什么状态：阀位未知，或就地时阀门处于中间。
- 阀门故障经 STOPPING 结束动作，不取消正在进行的停止。
- 换向直接切换线圈，不经过 STOPPING。
- POSITIONING 保持开始时的方向；`VP_SP` 被改到阀门身后时，动作经 STOPPING 结束，判为失败。
- `control_action`（单输出控制的阀门）只在 OPENING、OPENED、CLOSING、CLOSED 中改变。停止和定位对这种阀门没有意义。
- 块内部不读取任何输出。

## 测试

在子模块根目录运行：

- `deno task check`：外部检查，把 SCL 与状态机逐一对比。
- `deno task gen`：生成 PLC 内测试，输出到 `s7pro/`。

`s7pro/` 不纳入 git。其中的 S7 工程归档（`*.zip`、`*.zapNN`）不是生成物，`deno task gen` 只写入下面列出的文件，不删除任何文件。上 PLC 前先运行一次 `deno task gen`。

### 外部检查

- `tools/valve_machine.js`：`valve_state.schematex` 的解释器，每次跑一个 PLC 周期，给出期望输出。
  - 导出 STATES、`cases()`、`make_case()`、`parse_machine()`、`run_machine()` 等。
  - `cases()` 的枚举顺序也是单周期 PLC 测试的用例顺序。
- `tools/check_state.js`：把三个 SCL 用正则翻译成 JS，与状态机逐一对比。
  - 一个用例是一个状态加上从几类取值中选出的输入，使每个信号、每条转换都能覆盖到：限位开关（已接未动作、已接已动作、未接）、模式（远程、就地、阀门故障）、6 个阀位（无效、0、30、50、70、100 %）和命令。动作状态下还要变化定时器和动作开始时的阀位。共 20736 个用例。
  - 有差异或有转换从未被覆盖时，退出码为 1。
  - 局限：只认识现有的语法结构，不检查声明，定时器简化为 signal_over 和 overtime 输入。

### PLC 内测试

`tools/gen_tester.js` 生成：

| 文件 | 内容 |
|---|---|
| `s7pro/Valve_Test(step7\|pcs7\|portal).scl` | 单周期测试 |
| `s7pro/Valve_Loop_Test(step7\|pcs7\|portal).scl` | 闭环测试 |
| `s7pro/symbols.asc` | Step 7 符号表，step7 和 pcs7 共用 |
| `s7pro/Valve_Proc(*).scl` | 三个 Valve_Proc 源文件的副本，供导入 |
| `s7pro/Valve_EMLT(step7\|portal).scl` | 阀门模拟器的副本，PCS7 用 step7 版 |

每种测试的 Portal 版由 S7-1200 和 S7-1500 共用。

`s7pro/` 中的 `.scl` 文件都是 CRLF 换行，按各平台导入的编码写出：step7、pcs7 版为 GBK，Portal 版为带 BOM 的 UTF-8。仓库里的源文件仍是 UTF-8、LF。

测试 FC、模拟器及其 DB 只用于发布前测试，应用方不需要。

在 OB1 中调用两个 FC 即可，两个测试同时运行，互不影响。每个测试只跑一遍，要重跑时把对应结果块的 `restart` 置 TRUE。

#### 块号（Step 7、PCS7）

| 符号 | 块 |
|---|---|
| Valve_Proc | FB513 |
| Valve_EMLT | FB523 |
| Valve_Tester | FC513 |
| Valve_Test | DB513（FB513 的背景块） |
| Valve_Test_Result | DB523 |
| Valve_Test_Expect0..9 | DB524..DB533 |
| Valve_Loop_Tester | FC523 |
| Valve_Loop_Inst | DB540（FB513 的背景块） |
| Valve_Loop_EMLT | DB541（FB523 的背景块） |
| Valve_Loop_Result | DB542 |

Portal 版不生成符号表，块按名称引用，块号由 Portal 分配。

#### 单周期测试

用 `cases()` 的 20736 个用例，每个用例跑一个周期，检查状态机的每条转换。

- FC 每个周期跑 100 个用例，顺序与 `cases()` 相同。
- 每个用例先把状态和需保持的值（`dir_open`、`stop_by_cmd`、`last_VP`、`control_action`、两个结果标志）写入背景块，再以该用例的输入调用 Valve_Proc 一次。
- 输出编码成 WORD，与期望值比较：
  - bit 0..6：state
  - bit 7：open_action
  - bit 8：close_action
  - bit 9：stop_action
  - bit 10：control_action
  - bit 11：action_success
  - bit 12：action_error
  - bit 13：dir_open
  - bit 14：stop_by_cmd
  - bit 15：定时器被重启，只在动作状态下检查
- 调用后命令没有被复位时，实际值记为 `16#FFFF`。
- 有定时器到时的用例跨多个周期：
  - 第一个周期先在 UNKNOWN 下调用一次（停定时器），再在 STOPPING 下以该用例的 `signal_time`、`action_time` 调用一次（启动定时器，要到时的用 `TIME_SHORT`），然后结束本周期；
  - 等满 `ARM_WAIT` 后运行该用例，此时短定时器已到时。Step 7 和 PCS7 要先在 STOPPING 下再调用一次：SFB 定时器只在调用时更新 Q，而 Valve_Proc 先读 Q、后调用定时器。Portal 的 IEC 定时器在读 Q 时就会更新，所以 Portal 的测试直接运行该用例；
  - 用例运行后再在 UNKNOWN 下调用一次，免得短定时器影响下一个用例；
  - 须 `ARM_WAIT` > `TIME_SHORT`，现为 10 ms 和 7 ms。
- 等待的计时：Step 7、PCS7 用 SFC64（TIME_TCK）；Portal 版用结果块中的 `arm_wait : TON_TIME`。
- 期望值按最多 2592 个用例分成多个 DB，在 BEGIN 段逐个元素赋值，值为 0 的元素不写。

结果块 Valve_Test_Result：

- `restart`、`in_progress`、`done`、`all_passed`。
- `case_count`、`fail_count`。
- `first_fail`，以及首个失败用例的状态、状态内用例号、expect、actual。失败时用这些字段和 `make_case()` 对照定位。
- `next_state`、`state_case`：下一个用例。

#### 闭环测试

把 Valve_Proc 接到阀门模拟器 Valve_EMLT 上，跨多个周期检查完整的动作过程。测试设计、接线、时间参数和每个场景都写在生成的 `Valve_Loop_Test(*).scl` 的文件头里；场景表在 `tools/loop_test.js` 中。

- 每个周期先以 Valve_Proc 上一周期的输出调用模拟器，再以模拟器的输出调用 Valve_Proc。
- 模拟器的接线方式由 `mode` 选择：
  - `WIRE_1`：单个控制输出；
  - `WIRE_2`：开、关两个输出；
  - `WIRE_3`：开、关、停三个输出，线圈自保持。
- 故障通过写模拟器来模拟：就地、线圈无效、无阀位、阀门故障、阀门动作慢。没有限位开关的阀门用 `CP_wired`、`OP_wired` 为 FALSE 表示。
- 共 16 个场景。除单输出场景只用 WIRE_1 外，其余场景在 WIRE_2 和 WIRE_3 下各跑一次，共 31 个运行、81 个步骤。
- 每个运行先有一个初始化步骤，写入本运行的参数并重启 Valve_Proc。每个步骤在条件满足或时间到后结束，然后检查结果。
- 期望值按场景手写，不从状态机推算。
- 模拟器走一个全行程至少 5.5 s，整个测试需要 3～6 分钟，PLC 周期越长越慢。

结果块 Valve_Loop_Result：

- `restart`、`in_progress`、`done`、`all_passed`。
- `passed_count`、`fail_count`：按运行计数。
- `outcome[1..31]`：每个运行的结果，0 未运行，1 通过，2 超时，3 条件不符。
- `first_run`、`first_step`（0 为初始化步骤）、`first_outcome`、`first_state`、`first_VP`：第一次失败的情况。
- `step`：当前步骤，按所有运行连续编号。

#### 使用注意

- Step 7、PCS7：SFC64 须先从 Standard Library 的 System Function Blocks 复制到项目的 Blocks 中。
- 先编译 Valve_Proc 和 Valve_EMLT，再编译测试。
- PCS7 项目中须确认上表中的块空闲。

#### 验证情况

| 版本 | 外部检查 | 单周期测试 | 闭环测试 |
|---|---|---|---|
| step7 | 通过 | 通过（CPU 315-2 PN/DP，20736 个用例） | 通过（CPU 315-2 PN/DP，31 个运行） |
| pcs7 | 通过 | 未运行 | 未运行 |
| portal | 通过 | 通过（CPU 1212C、1512SP-1 PN、1513-1 PN，各 20736 个用例） | 通过（CPU 1212C、1512SP-1 PN、1513-1 PN，各 31 个运行） |
