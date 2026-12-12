# Valve_Proc

The electric valve actuator function block Valve_Proc (title `Electric valve actuator, optional position feedback`), implemented as a state machine, used by the valve converter of S7_SCL_Gen.

## Files

| File | Description |
|---|---|
| `Valve_Proc(step7).scl` | Step 7 (S7-300/400) |
| `Valve_Proc(portal).scl` | TIA Portal (S7-1200/1500) |
| `Valve_Proc(pcs7).scl` | PCS7: same interface and code as the step7 version, with attributes added (`S7_m_c`, `S7_shortcut`, `S7_dynamic`, ...) |
| `Valve_DP(step7).scl` | An older Step 7 block for a valve on PROFIBUS DP; not a state machine and not covered by the tools |
| `valve_state.schematex` | State machine of the valve |
| `valve_state.drawio` | Diagram of the state machine |
| `tools/` | Test tools (Deno scripts) and the valve emulator `Valve_EMLT(step7\|portal).scl` |
| `s7pro/` | S7 projects and import files for the PLC tests |

`valve_state.schematex` is the only source of truth for the state machine; its syntax and rules are described in its header. The three SCL files and the drawio diagram follow it. After changing the state machine, check the SCL files with `deno task check`.

## State machine highlights

- One state machine covers every valve, with or without limit switches or position feedback.
  - `CP_wired` and `OP_wired` (default TRUE) tell whether a limit switch is wired. Without it, the end is taken from the valve position within `FT_zone`.
  - Without a limit switch and without a valid position, a move ends in UNKNOWN when `action_time` has elapsed.
- The state is kept in the static variable `state`: UNKNOWN 0, STOPED 1, CLOSED 2, OPENED 4, STOPPING 8, CLOSING 16, OPENING 32, POSITIONING 64. There is no state output.
- A move that does not end at a limit switch goes through STOPPING, which outputs `stop_action` for `signal_time`. This covers a target reached, a target passed, no response, `action_time` elapsed and a valve error. A valve with self-holding coils therefore stops at a position target.
- Every cycle runs the Prologue, at most one transition, then the Epilogue, all given in the header of `valve_state.schematex` as assignments. The Prologue derives the signals and filters the commands; the Epilogue resets the commands.
- The commands are filtered in the Prologue: while blocked every command is discarded; a command that cannot act is discarded (open while fully open, close while fully closed, position without a valid position or already in the zone); of the commands left only the first in the order stop, open, close, position is kept.
- The result of an action is given by the flags `action_success` and `action_error`:
  - both are cleared when a command is accepted;
  - both FALSE means the result cannot be judged;
  - both are FALSE while the valve is blocked (local mode or valve error): the Prologue clears them together with the commands, and a stop that ends while blocked is not judged.
- Local mode cancels a move at once. In local mode a valve between the ends is UNKNOWN: it may be moved locally, so the block cannot tell a stop from a move. UNKNOWN therefore means that the block does not know the state of the valve: the position is unknown, or the valve is between the ends in local mode.
- A valve error ends a move through STOPPING and does not cancel a running stop.
- A reversal switches the coils directly, without STOPPING.
- POSITIONING keeps the direction it started with. If `VP_SP` is moved behind the valve, the move ends in STOPPING with a failure.
- `control_action` (a valve with one control output) is set only in OPENING, OPENED, CLOSING and CLOSED. Stop and positioning have no meaning for such a valve.
- No output is read inside the block.

## Testing

Run in the root of this repository:

- `deno task check`: external check, compares the SCL files with the state machine.
- `deno task gen`: generates the PLC tests into `s7pro/`.

`s7pro/` is not tracked by git. The S7 project archives in it (`*.zip`, `*.zapNN`) are not generated: `deno task gen` writes only the files listed below and deletes nothing. Run `deno task gen` before testing on a PLC.

### External check

- `tools/valve_machine.js`: interpreter of `valve_state.schematex`; runs one PLC cycle and gives the expected outputs.
  - Exports STATES, `cases()`, `make_case()`, `parse_machine()`, `run_machine()` and others.
  - The order in which `cases()` enumerates the cases is also the order of the cases in the one-cycle PLC test.
- `tools/check_state.js`: translates the three SCL files to JavaScript with regular expressions and compares them with the state machine.
  - A case is a state and values taken from a few classes, so that every signal and every transition is reached: limit switches (wired and off, wired and on, unwired), mode (remote, local, valve error), 6 valve positions (invalid, 0, 30, 50, 70, 100 %) and the commands. In a moving state, the timers and the position at the start of the move are varied as well. 20736 cases in all.
  - The exit code is 1 when there are differences or a transition is never taken.
  - Limits: only the constructs used today are understood, declarations are not checked, and the timers are reduced to the inputs signal_over and overtime.

### PLC tests

`tools/gen_tester.js` generates:

| File | Content |
|---|---|
| `s7pro/Valve_Test(step7\|pcs7\|portal).scl` | One-cycle test |
| `s7pro/Valve_Loop_Test(step7\|pcs7\|portal).scl` | Closed-loop test |
| `s7pro/symbols.asc` | Step 7 symbol table, shared by step7 and pcs7 |
| `s7pro/Valve_Proc(*).scl` | Copies of the three Valve_Proc sources, for import |
| `s7pro/Valve_EMLT(step7\|portal).scl` | Copies of the valve emulator; PCS7 uses the step7 version |

The Portal version of each test is shared by S7-1200 and S7-1500.

All `.scl` files in `s7pro/` have CRLF line endings, in the encoding each platform imports: GBK for step7 and pcs7, UTF-8 with BOM for Portal. The sources in the repository stay UTF-8 with LF.

The testers, the emulator and their DBs are only for testing before a release; applications do not need them.

Call both FCs in OB1; they run at the same time without affecting each other. Each test runs once. Set `restart` of its result DB to TRUE to run it again.

#### Block numbers (Step 7, PCS7)

| Symbol | Block |
|---|---|
| Valve_Proc | FB513 |
| Valve_EMLT | FB523 |
| Valve_Tester | FC513 |
| Valve_Test | DB513 (instance DB of FB513) |
| Valve_Test_Result | DB523 |
| Valve_Test_Expect0..9 | DB524..DB533 |
| Valve_Loop_Tester | FC523 |
| Valve_Loop_Inst | DB540 (instance DB of FB513) |
| Valve_Loop_EMLT | DB541 (instance DB of FB523) |
| Valve_Loop_Result | DB542 |

The Portal version has no symbol table: blocks are referenced by name and Portal assigns the block numbers.

#### One-cycle test

It checks every transition of the state machine in one cycle each, with the 20736 cases of `cases()`.

- The FC runs 100 cases per cycle, in the order of `cases()`.
- Each case writes the state and the retained values (`dir_open`, `stop_by_cmd`, `last_VP`, `control_action`, the result flags) into the instance DB, then calls Valve_Proc once with the inputs of the case.
- The outputs are encoded into a WORD and compared with the expected value:
  - bit 0..6: state
  - bit 7: open_action
  - bit 8: close_action
  - bit 9: stop_action
  - bit 10: control_action
  - bit 11: action_success
  - bit 12: action_error
  - bit 13: dir_open
  - bit 14: stop_by_cmd
  - bit 15: the timers were restarted; checked only in a moving state
- A command that is not reset after the call makes the actual value `16#FFFF`.
- A case in which a timer runs out spans several cycles:
  - the first cycle calls once in UNKNOWN (stops the timers), then once in STOPPING with the `signal_time` and `action_time` of the case (starts them; `TIME_SHORT` for a timer that runs out), and ends the cycle;
  - once `ARM_WAIT` has elapsed, the case runs and the short timers have run out. In Step 7 and PCS7 one more call in STOPPING comes first: an SFB TON updates Q only when it is called, and Valve_Proc reads Q before it calls the timer. An IEC timer (Portal) updates Q when it is read, so the Portal test runs the case directly;
  - after the case, one more call in UNKNOWN keeps the short timers from affecting the next case;
  - `ARM_WAIT` must be greater than `TIME_SHORT`; they are 10 ms and 7 ms.
- Timing the wait: Step 7 and PCS7 use SFC64 (TIME_TCK); the Portal version uses `arm_wait : TON_TIME` in the result DB.
- The expected values are split into DBs of at most 2592 cases, assigned element by element in the BEGIN section. Elements whose value is 0 are not written.

Result DB Valve_Test_Result:

- `restart`, `in_progress`, `done`, `all_passed`.
- `case_count`, `fail_count`.
- `first_fail`, and the state, case number within the state, expect and actual of the first failed case. Match them with `make_case()` to find the case.
- `next_state`, `state_case`: the next case.

#### Closed-loop test

It connects Valve_Proc to the valve emulator Valve_EMLT and checks whole actions over many cycles. The design of the test, the wiring, the timing and every scenario are written in the header of the generated `Valve_Loop_Test(*).scl`. The scenarios are in `tools/loop_test.js`.

- Every cycle calls the emulator with the outputs Valve_Proc gave in the last cycle, then Valve_Proc with the outputs of the emulator.
- The emulator runs as one of three wirings, its `mode`:
  - `WIRE_1`: one control output;
  - `WIRE_2`: open and close outputs;
  - `WIRE_3`: open, close and stop outputs, with self-holding coils.
- Failures are given by writing into the emulator: local mode, a coil without effect, no valve position, a valve error, a slow valve. A valve without limit switches is `CP_wired` and `OP_wired` FALSE.
- 16 scenarios. All but the one-output scenario run with WIRE_2 and WIRE_3, the one-output scenario with WIRE_1 only: 31 runs, 81 steps.
- Each run starts with a setup step that writes the values of the run and restarts Valve_Proc. Each step ends when its condition holds or its time has elapsed, and is then checked.
- The expectations are written by hand for each scenario, not computed from the state machine.
- A full stroke of the emulator takes at least 5.5 s, so the test takes 3 to 6 minutes, longer with a longer PLC cycle.

Result DB Valve_Loop_Result:

- `restart`, `in_progress`, `done`, `all_passed`.
- `passed_count`, `fail_count`: runs.
- `outcome[1..31]`: per run, 0 not run, 1 passed, 2 time limit, 3 condition.
- `first_run`, `first_step` (0 is the setup), `first_outcome`, `first_state`, `first_VP`: the first failure.
- `step`: the current step, counted over all runs.

#### Notes

- Step 7, PCS7: copy SFC64 from System Function Blocks of the Standard Library into the Blocks of the project first.
- Compile Valve_Proc and Valve_EMLT before the tests.
- In a PCS7 project, make sure the blocks in the table above are free.

#### Status

| Version | External check | One-cycle test | Closed-loop test |
|---|---|---|---|
| step7 | passed | passed (CPU 315-2 PN/DP, 20736 cases) | passed (CPU 315-2 PN/DP, 31 runs) |
| pcs7 | passed | not run | not run |
| portal | passed | passed (CPU 1212C, 1512SP-1 PN, 1513-1 PN, 20736 cases each) | passed (CPU 1212C, 1512SP-1 PN, 1513-1 PN, 31 runs each) |
