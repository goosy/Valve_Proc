# Changelog

## v1.4 - 2026-12-14

The control logic is rewritten as a state machine. The Step 7 and Portal
interfaces only gain two inputs, at addresses that keep the parameters after
them in place; the PCS7 interface loses its message parameters (see Removed).

### Added

- Inputs `CP_wired` and `OP_wired` (default TRUE): whether the close and open
  limit switches are wired. Without a switch, the end is taken from the valve
  position within `FT_zone`; without a switch and without a valid position, a
  move ends in UNKNOWN when `action_time` has elapsed.
- State machine definition `valve_state.schematex`; the three SCL versions
  and `valve_state.drawio` follow it. Its header gives, as assignments, the
  Prologue run before the transitions (the signals and the command filter) and
  the Epilogue run after them (the commands are reset).
- Test tools (Deno): `deno task check` checks the three SCL versions against
  the state machine definition; `deno task gen` generates into `s7pro/` the
  in-PLC tests for Step 7, PCS7 and Portal (a one-cycle test of every
  transition and a closed-loop test with the valve emulator
  `tools/Valve_EMLT`), with copies of the sources, in the encoding each
  platform imports. `s7pro/` also holds the S7 test projects and is not
  tracked.
- README in English and Chinese.

### Changed

- The state is kept in the static variable `state`: UNKNOWN 0, STOPED 1,
  CLOSED 2, OPENED 4, STOPPING 8, CLOSING 16, OPENING 32, POSITIONING 64. The
  former `mode` and its `*_STATUS` constants are gone.
- Every move that does not end at a limit switch goes through STOPPING, which
  outputs `stop_action` for `signal_time`: a target reached or passed, no
  response, `action_time` elapsed, a valve error.
- `action_success` and `action_error` are cleared when a command is accepted,
  both FALSE means the result cannot be judged, and both are FALSE while the
  valve is in local mode or has an error.
- Local mode cancels a move at once; a valve error ends it through STOPPING
  and does not cancel a running stop.
- In local mode a valve between the ends is UNKNOWN: it may be moved locally,
  so the block cannot tell a stop from a move. UNKNOWN thus means that the
  block does not know the state of the valve; STOPED is the middle position in
  remote mode only.
- A reversal switches the coils directly, without STOPPING.
- A positioning keeps the direction it started with; when `VP_SP` is moved
  behind the valve, it stops and fails.
- Commands are filtered before the transitions, in the Prologue: in local mode
  or on a valve error every command is discarded; a command that cannot act is
  discarded (open while fully open, close while fully closed, position without
  a valid position or already within `FT_zone` of `VP_SP`); of the commands
  left, only the first in the order stop, open, close, position is kept.
  Commands are reset when the block ends, in the Epilogue.
- A raw position equal to `overflow_SP` or `underflow_SP` counts as out of
  range (before, only a value beyond them).
- `control_action` changes only in OPENING, OPENED, CLOSING and CLOSED.
- All three versions use the title "Electric valve actuator, optional position
  feedback", and the comments are in English.

### Removed

- PCS7 version: the ALARM_8P messages, with the inputs `EV_ID`, `RUNUPCYC`
  and `MSG_LOCK`, the outputs `QMSG_ERR`, `QMSG_SUP`, `MSG_STAT` and
  `MSG_ACK`, and the call in OB100. CFC charts connected to these parameters
  must be updated.

### Fixed

- A positioning of a valve with self-holding coils (open, close and stop
  outputs) did not stop at the target, because `stop_action` was not output.
- A valve without limit switches had no handling of its ends.

## v1.4 - 2026-12-14 (中文)

控制逻辑重写为状态机。Step 7 和 Portal 版本的接口只新增两个输入，所在地址不影响其后参数的位置；
PCS7 版本的接口去掉了报警参数（见"删除"）。

### 新增

- 输入 `CP_wired` 和 `OP_wired`（默认 TRUE）：是否接了全关、全开限位开关。
  没有限位开关时，阀位在 `FT_zone` 以内即视为到达该端；既没有限位开关、阀位也无效时，
  动作到 `action_time` 后进入 UNKNOWN。
- 状态机定义 `valve_state.schematex`；三个 SCL 版本和 `valve_state.drawio` 均以其为准。
  其文件头以赋值的形式给出在转换之前执行的前序（Prologue，计算信号、过滤命令）
  和在转换之后执行的后序（Epilogue，清零命令）。
- 测试工具（Deno）：`deno task check` 按状态机定义检查三个 SCL 版本；
  `deno task gen` 把 Step 7、PCS7、Portal 的 PLC 内测试（逐条转换的单周期测试，
  以及接阀门模拟器 `tools/Valve_EMLT` 的闭环测试）和源文件副本，按各平台导入的编码生成到
  `s7pro/`。`s7pro/` 还放着 S7 测试工程，不纳入 git。
- 中英文 README。

### 变更

- 状态保存在静态变量 `state` 中：UNKNOWN 0、STOPED 1、CLOSED 2、OPENED 4、STOPPING 8、
  CLOSING 16、OPENING 32、POSITIONING 64。原来的 `mode` 及其 `*_STATUS` 常量已去掉。
- 凡不是停在限位开关上的动作结束，都经过 STOPPING，输出 `stop_action` 持续 `signal_time`：
  到达或越过目标、无响应、`action_time` 到时、阀门故障。
- `action_success`、`action_error` 在接受命令时清零；两者都为 FALSE 表示无法判断；
  就地或阀门故障时两者都为 FALSE。
- 就地立即取消动作；阀门故障经 STOPPING 结束动作，不取消正在进行的停止。
- 就地时处于中间位置的阀门为 UNKNOWN：它可能正被就地操作，本块无法区分停止和动作。
  因此 UNKNOWN 表示本块不知道阀门处于什么状态；STOPED 只用于远程时的中间位置。
- 换向直接切换线圈，不经过 STOPPING。
- 定位保持开始时的方向；`VP_SP` 被改到阀门身后时停止，判为失败。
- 命令在转换之前于前序中过滤：就地或阀门故障时丢弃全部命令；无法执行的命令被丢弃
  （全开时的开、全关时的关、阀位无效或已在 `VP_SP` 的 `FT_zone` 以内时的定位）；
  剩下的命令按停止、开、关、定位的顺序只保留第一个。命令在块结束时于后序中清零。
- 阀位采集值等于 `overflow_SP` 或 `underflow_SP` 时即视为溢出（以前须超过它们）。
- `control_action` 只在 OPENING、OPENED、CLOSING、CLOSED 中改变。
- 三个版本的标题统一为 "Electric valve actuator, optional position feedback"，注释改为英文。

### 删除

- PCS7 版本：ALARM_8P 报警，连同输入 `EV_ID`、`RUNUPCYC`、`MSG_LOCK`，输出 `QMSG_ERR`、
  `QMSG_SUP`、`MSG_STAT`、`MSG_ACK`，以及 OB100 中的调用。连接了这些参数的 CFC 图需要修改。

### 修复

- 线圈自保持的阀门（开、关、停三个输出）定位时到达目标不停，原因是没有输出 `stop_action`。
- 没有限位开关的阀门，到达两端时没有相应处理。
