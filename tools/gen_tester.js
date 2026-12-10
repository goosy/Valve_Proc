// Generate the PLC test of Valve_Proc from valve_state.schematex.
//
// Usage: deno task gen
// Writes s7pro/Valve_Test(step7).scl and s7pro/Valve_Test(pcs7).scl with their
// common symbol table s7pro/symbols.asc, and s7pro/Valve_Test(portal).scl for an
// S7-1200 or S7-1500 in TIA Portal (no symbol table: Portal blocks are
// referenced by name). It also copies the three Valve_Proc(*).scl and the valve
// emulators tools/Valve_EMLT(step7|portal).scl into s7pro/; the Step 7 emulator
// serves PCS7 as well.
// All .scl files in s7pro/ have CRLF line endings, in GBK for Step 7 and PCS7
// and in UTF-8 with BOM for Portal. s7pro/ also holds the S7 projects (*.zip,
// *.zapNN), which are not generated: only the files named here are written,
// nothing is deleted.
//
// It also writes s7pro/Valve_Loop_Test(step7|pcs7|portal).scl, the closed-loop
// test of tools/loop_test.js, which runs Valve_Proc with the valve emulator.
//
// The test FC runs Valve_Proc for one cycle in every case of valve_machine.js
// cases(): it writes the state and the retained values into a test instance DB,
// calls the FB and compares the outputs with the expected ones, which this
// script computes from the state machine file and stores in DBs.

import iconv from 'npm:iconv-lite@0.6';
import {
    STATES, MOVING_STATES, VP_SP, FT_ZONE, VP_RAWS, SIDES, MODES, COMMAND_SETS, TIMERS, LAST_DELTAS,
    dimensions, case_count, cases, parse_machine, run_machine,
} from './valve_machine.js';
import { loop_source, RUNS, STEPS } from './loop_test.js';

const root = new URL('../', import.meta.url);
const OUT_DIR = 's7pro/';

// The .scl files in s7pro/ have CRLF line endings and the encoding each Siemens
// tool imports: GBK for Step 7 and PCS7, UTF-8 with BOM for Portal.
const BOM = String.fromCharCode(0xFEFF);
const CR = String.fromCharCode(0x0D);
const LF = String.fromCharCode(0x0A);
const ENCODINGS = {
    step7: { encoding: 'gbk', bom: false },
    pcs7: { encoding: 'gbk', bom: false },
    portal: { encoding: 'utf8', bom: true },
};
function write_scl(name, text, platform) {
    const { encoding, bom } = ENCODINGS[platform];
    const crlf_text = text.replace(BOM, '').replaceAll(CR, '').replaceAll(LF, CR + LF);
    Deno.writeFileSync(new URL(name, root), iconv.encode(crlf_text, encoding, { addBOM: bom }));
}

const CASES_PER_CYCLE = 100;
const TIME_SHORT = 7;      // signal_time or action_time of a timer that runs out in a case (ms)
const ARM_WAIT = 10;       // time from arming the timers to running the case (ms)
const TIME_LONG = 3600000; // signal_time or action_time of a timer that does not run out (ms)
const CHUNK = 2592;        // cases in one expectation DB at most (5 KB)
// Block numbers of the symbol table. valve_proc is the number of Valve_Proc in
// S7_SCL_Gen (src/converters/valve.yaml); change it if the project uses another.
// expect is the first of the DBs with the expectations. The loop_ blocks are
// those of the closed-loop test.
const SYMBOLS = {
    test: 513, inst: 513, result: 523, expect: 524, valve_proc: 513, emulator: 523,
    loop_test: 523, loop_inst: 540, loop_emulator: 541, loop_result: 542,
};

// Expected values after one case as a WORD:
//   bits 0..6  state
//   bit 7      open_action
//   bit 8      close_action
//   bit 9      stop_action
//   bit 10     control_action
//   bit 11     action_success
//   bit 12     action_error
//   bit 13     dir_open
//   bit 14     stop_by_cmd
//   bit 15     the timers are restarted (only in a moving state)
const BITS = {
    open_action: 7, close_action: 8, stop_action: 9, control_action: 10,
    action_success: 11, action_error: 12, dir_open: 13, stop_by_cmd: 14,
};
function encode(o) {
    let w = o.state;
    for (const [name, bit] of Object.entries(BITS)) if (o[name]) w |= 1 << bit;
    if (MOVING_STATES.includes(o.state) && o.restart) w |= 1 << 15;
    return w;
}

const machine = parse_machine();
const codes = Object.values(STATES);

// The expectations, split into DBs of at most CHUNK cases, in the order of cases().
const chunks = []; // { state index, first case, words }
for (const [si, code] of codes.entries()) {
    const n = case_count(code);
    for (let first = 0; first < n; first += CHUNK) chunks.push({ si, code, first, words: [] });
}
for (const input of cases()) {
    const chunk = chunks.findLast(c => c.code === input.state && c.first <= input.k);
    chunk.words.push(encode(run_machine(machine, input)));
}
const total = chunks.reduce((n, c) => n + c.words.length, 0);
const expect_name = i => `Valve_Test_Expect${i}`;

// ---- SCL text, for both syntaxes ----

function source(platform, title) {
    const portal = platform === 'portal';
    const L = name => portal ? `#${name}` : name;            // a local name
    const hex = w => portal ? `16#${w.toString(16).toUpperCase().padStart(4, '0')}`
        : `W#16#${w.toString(16).toUpperCase().padStart(4, '0')}`;
    const R = '"Valve_Test_Result"';
    const T = '"Valve_Test"';
    const call = (args) => portal ? `${T}(${args});` : `"Valve_Proc".${T}(${args});`;
    const real = v => v.toFixed(1);

    const expect_dbs = chunks.map((c, i) => {
        const assignments = c.words.map((w, k) => w ? `expect[${k}] := ${hex(w)};` : '').filter(Boolean);
        const lines = [];
        for (let k = 0; k < assignments.length; k += 4) lines.push('  ' + assignments.slice(k, k + 4).join(' '));
        const head = portal
            ? `DATA_BLOCK "${expect_name(i)}"
TITLE = Valve_Proc test expectations
{ S7_Optimized_Access := 'TRUE' }
AUTHOR : Goosy
FAMILY : GooLib
VERSION : 0.1
NON_RETAIN
   VAR
      expect : Array[0..${c.words.length - 1}] of Word;   // cases ${c.first} .. of state ${c.code}
   END_VAR

BEGIN`
            : `DATA_BLOCK "${expect_name(i)}"
TITLE = 'Valve_Proc test expectations'
AUTHOR : Goosy
FAMILY : GooLib
STRUCT
  expect : ARRAY[0..${c.words.length - 1}] OF WORD;   // cases ${c.first} .. of state ${c.code}
END_STRUCT
BEGIN`;
        return `${head}\n${lines.join('\n')}\nEND_DATA_BLOCK`;
    }).join('\n\n');

    // the case of a state: dims and the CASE branches
    const branch = (label, body) => portal ? `    ${label}:\n${body}` : `    ${label}:\n${body}`;
    const state_case = codes.map((code, si) => {
        const [, , , , flag_n, event_n] = dimensions(code);
        return branch(si, `      ${L('code')} := ${code};
      ${L('count')} := ${case_count(code)};
      ${L('flag_n')} := ${flag_n};
      ${L('event_n')} := ${event_n};`);
    }).join('\n');
    const read_expect = chunks.map((c, i) => branch(i,
        `      ${L('expect')} := "${expect_name(i)}".expect[${R}.state_case - ${c.first}];`)).join('\n');
    const chunk_of = chunks.map((c, i) =>
        `  IF ${R}.next_state = ${c.si} AND ${R}.state_case >= ${c.first} THEN ${L('chunk')} := ${i}; END_IF;`).join('\n');
    const vp_case = VP_RAWS.map((raw, i) => branch(i, `      ${L('raw')} := ${raw};`)).join('\n');
    const cmd_case = COMMAND_SETS.map((set, i) => branch(i, `      ${L('cmds')} := ${set};`)).join('\n');
    const delta_case = LAST_DELTAS.map((d, i) => branch(i, `      ${L('delta')} := ${real(d)};`)).join('\n');
    const moving = MOVING_STATES.map(c => `${L('code')} = ${c}`).join(' OR ');
    const moving_after = MOVING_STATES.map(c => `${T}.state = ${c}`).join(' OR ');
    const actual_bits = Object.entries(BITS).map(([name, bit]) =>
        `    IF ${T}.${name} THEN ${L('actual')} := ${L('actual')} OR ${hex(1 << bit)}; END_IF;`).join('\n');
    const else_ = portal ? '    ELSE' : '    ELSE:';
    const case_args = [
        `CP := ${L('in_CP')}, OP := ${L('in_OP')}, CP_wired := ${L('in_CP_wired')}, OP_wired := ${L('in_OP_wired')}`,
        `remote := ${L('in_remote')}, error := ${L('in_error')}, AI := INT_TO_WORD(${L('raw')})`,
        `VP_SP := ${real(VP_SP)}, FT_zone := ${FT_ZONE}`,
        `signal_time := ${L('t_signal')}, action_time := ${L('t_action')}`,
        `close_CMD := ${L('cmd_close')}, open_CMD := ${L('cmd_open')}, position_CMD := ${L('cmd_position')}, stop_CMD := ${L('cmd_stop')}`,
    ].join(',\n        ');
    const idle_args = [
        'CP := FALSE, OP := FALSE, CP_wired := TRUE, OP_wired := TRUE',
        `remote := TRUE, error := FALSE, AI := INT_TO_WORD(${VP_RAWS[3]})`,
        `VP_SP := ${real(VP_SP)}, FT_zone := ${FT_ZONE}`,
        `signal_time := ${L('t_signal')}, action_time := ${L('t_action')}`,
        `close_CMD := ${L('cmd_close')}, open_CMD := ${L('cmd_open')}, position_CMD := ${L('cmd_position')}, stop_CMD := ${L('cmd_stop')}`,
    ].join(',\n        ');
    const clear_cmds = `${L('cmd_close')} := FALSE; ${L('cmd_open')} := FALSE; ${L('cmd_position')} := FALSE; ${L('cmd_stop')} := FALSE;`;
    // the timers of the case: TIMERS[i] is [signal_over, overtime]
    const timer_times = TIMERS.map(([s, a], i) => branch(i,
        `      ${L('t_signal')} := ${s ? L('TIME_SHORT') : L('TIME_LONG')};\n      ${L('t_action')} := ${a ? L('TIME_SHORT') : L('TIME_LONG')};`)).join('\n');
    const now = portal ? null : 'TIME_TO_DINT(SFC64())';

    const temps = [
        ['n', 'INT', 'cases run in this cycle'],
        ['code', 'INT', 'state of the case'],
        ['count', 'INT', 'cases of the state'],
        ['flag_n', 'INT', 'values of the flag dimension'],
        ['event_n', 'INT', 'values of the event dimension'],
        ['k', 'INT', 'case number within the state'],
        ['rest', 'INT', ''],
        ['cp_i', 'INT', ''], ['op_i', 'INT', ''], ['mode_i', 'INT', ''], ['vp_i', 'INT', ''],
        ['flag_i', 'INT', ''], ['event_i', 'INT', ''], ['timer_i', 'INT', ''], ['delta_i', 'INT', ''],
        ['chunk', 'INT', 'expectation DB of the case'],
        ['cmds', 'INT', 'commands of the case, bit k is the k-th of stop, open, close, position'],
        ['raw', 'INT', 'AI of the case'],
        ['delta', 'REAL', 'last_VP minus VP'],
        ['pos', 'REAL', 'VP of the case'],
        ['t_signal', 'DINT', 'signal_time of the case (ms)'],
        ['t_action', 'DINT', 'action_time of the case (ms)'],
        ['in_CP', 'BOOL', ''], ['in_OP', 'BOOL', ''], ['in_CP_wired', 'BOOL', ''], ['in_OP_wired', 'BOOL', ''],
        ['in_remote', 'BOOL', ''], ['in_error', 'BOOL', ''],
        ['cmd_close', 'BOOL', ''], ['cmd_open', 'BOOL', ''], ['cmd_position', 'BOOL', ''], ['cmd_stop', 'BOOL', ''],
        ['timed', 'BOOL', 'a timer runs out in the case'],
        ['expect', 'WORD', ''], ['actual', 'WORD', ''],
        ...(portal ? [] : [['elapsed', 'DINT', 'time since the timers were armed (ms)']]),
    ];
    const ptype = { INT: 'Int', REAL: 'Real', DINT: 'DInt', BOOL: 'Bool', WORD: 'Word' };
    const temp_decl = temps.map(([n, t, c]) => portal
        ? `      ${`${n} : ${ptype[t]};`.padEnd(30)}${c ? `// ${c}` : ''}`.trimEnd()
        : `  ${`${n} : ${t};`.padEnd(30)}${c ? `// ${c}` : ''}`.trimEnd()).join('\n');
    const consts = [
        ['CASES_PER_CYCLE', 'Int', CASES_PER_CYCLE, ''],
        ['CASE_TOTAL', 'DInt', total, ''],
        ['STATE_COUNT', 'Int', codes.length, ''],
        ['TIME_LONG', 'DInt', TIME_LONG, 'a timer that does not run out (ms)'],
        ['TIME_SHORT', 'DInt', TIME_SHORT, 'a timer that runs out (ms)'],
        portal ? ['ARM_WAIT', 'Time', `T#${ARM_WAIT}ms`, 'time from arming to running the case']
            : ['ARM_WAIT', 'DInt', ARM_WAIT, 'time from arming to running the case (ms)'],
    ];
    const const_decl = portal
        ? `   VAR CONSTANT\n${consts.map(([n, t, v, c]) => `      ${`${n} : ${t} := ${v};`.padEnd(34)}${c ? `// ${c}` : ''}`.trimEnd()).join('\n')}\n   END_VAR`
        : `CONST\n${consts.map(([n, , v, c]) => `  ${`${n} := ${v};`.padEnd(30)}${c ? `// ${c}` : ''}`.trimEnd()).join('\n')}\nEND_CONST`;

    const result_fields = [
        ['restart', 'BOOL', '', 'set to TRUE to run the test again'],
        ['in_progress', 'BOOL', '', 'Valve_Tester is called and not done'],
        ['done', 'BOOL', '', 'all cases have run'],
        ['all_passed', 'BOOL', '', 'done, and no case failed'],
        ['case_count', 'DINT', '', 'cases run so far'],
        ['fail_count', 'DINT', '', 'cases failed so far'],
        ['first_fail', 'DINT', portal ? ' := -1' : ' := L#-1', 'number of the first failed case, -1 for none'],
        ['first_state', 'INT', '', 'its state before the cycle'],
        ['first_case', 'INT', '', 'its number within the state'],
        ['first_expect', 'WORD', '', 'its expected values'],
        ['first_actual', 'WORD', '', 'its actual values'],
        ['next_state', 'INT', '', 'the next case: index of the state'],
        ['state_case', 'INT', '', 'and number of the case within the state'],
        ['armed', 'BOOL', '', 'the timers are armed for the next case'],
        portal ? ['arm_wait', 'TON_TIME', '', 'time since the timers were armed']
            : ['armed_at', 'DINT', '', 'TIME_TCK when the timers were armed (ms)'],
    ];
    const result_decl = result_fields.map(([n, t, init, c]) => portal
        ? `      ${`${n} : ${ptype[t] ?? t}${init};`.padEnd(30)}// ${c}`
        : `  ${`${n} : ${t}${init};`.padEnd(30)}// ${c}`).join('\n');
    const result_db = portal
        ? `DATA_BLOCK "Valve_Test_Result"
TITLE = Valve_Proc test result
{ S7_Optimized_Access := 'TRUE' }
AUTHOR : Goosy
FAMILY : GooLib
VERSION : 0.1
NON_RETAIN
   VAR
${result_decl}
   END_VAR

BEGIN

END_DATA_BLOCK`
        : `DATA_BLOCK "Valve_Test_Result"
TITLE = 'Valve_Proc test result'
AUTHOR : Goosy
FAMILY : GooLib
STRUCT
${result_decl}
END_STRUCT
BEGIN
END_DATA_BLOCK`;
    const inst_db = portal
        ? `DATA_BLOCK "Valve_Test"
{ S7_Optimized_Access := 'FALSE' }
VERSION : 0.1
NON_RETAIN
"Valve_Proc"

BEGIN

END_DATA_BLOCK`
        : `DATA_BLOCK "Valve_Test" "Valve_Proc"
BEGIN
END_DATA_BLOCK`;
    const fc_head = portal
        ? `FUNCTION "Valve_Tester" : Void
TITLE = Valve_Proc test
{ S7_Optimized_Access := 'TRUE' }
AUTHOR : Goosy
FAMILY : GooLib
VERSION : 1.0
   VAR_TEMP
${temp_decl}
   END_VAR

${const_decl}`
        : `FUNCTION "Valve_Tester" : VOID
TITLE = 'Valve_Proc test'
AUTHOR : Goosy
FAMILY : GooLib
VERSION : '1.0'

${const_decl}

VAR_TEMP
${temp_decl}
END_VAR`;
    const arm_start = portal
        ? `${R}.arm_wait(IN := FALSE, PT := #ARM_WAIT);\n      ${R}.arm_wait(IN := TRUE, PT := #ARM_WAIT);`
        : `${R}.armed_at := ${now};`;
    const arm_check = portal
        ? `${R}.arm_wait(IN := TRUE, PT := #ARM_WAIT);
      IF NOT ${R}.arm_wait.Q THEN
        EXIT;
      END_IF;`
        : `// a negative value is a wrap of TIME_TCK
      elapsed := ${now} - ${R}.armed_at;
      IF elapsed >= 0 AND elapsed < ARM_WAIT THEN
        EXIT;
      END_IF;`;
    const restart_reset = portal ? `\n  ${R}.arm_wait(IN := FALSE, PT := #ARM_WAIT);` : '';
    const disarm = portal ? `\n      ${R}.arm_wait(IN := FALSE, PT := #ARM_WAIT);` : '';
    // An SFB TON (Step 7, PCS7) updates Q only when it is called, and Valve_Proc
    // reads Q before it calls the timer: one more call in STOPPING lets the
    // timers take in that they have run out. An IEC timer (Portal) updates Q
    // when it is read, so there the extra call would already leave STOPPING.
    const refresh = portal ? '' : `
    // an SFB TON updates Q only when it is called
    ${clear_cmds}
    ${T}.state := ${STATES.STOPPING};
    ${call(idle_args)}`;

    const setup = portal
        ? `Before compiling, compile Valve_Proc(portal).scl. The blocks are referenced by
// name and Portal assigns their numbers:
//   Valve_Proc            FB   the block under test
//   Valve_Tester          FC   this test
//   Valve_Test            DB   instance DB of Valve_Proc, used only by this test
//   Valve_Test_Result     DB   the result
//   Valve_Test_Expect0 .. Valve_Test_Expect${chunks.length - 1}  DB   expected values`
        : `Before compiling, compile Valve_Proc(${platform}).scl, copy SFC 64 TIME_TCK from the
// Standard Library into the block folder and import the symbols of
// symbols.asc:
//   Valve_Proc            FB ${SYMBOLS.valve_proc}   VALVE main AI FB
//   Valve_Tester          FC ${SYMBOLS.test}
//   Valve_Test            DB ${SYMBOLS.inst}   instance DB of Valve_Proc (FB ${SYMBOLS.valve_proc}), used only by this test
//   Valve_Test_Result     DB ${SYMBOLS.result}
//   Valve_Test_Expect0 .. Valve_Test_Expect${chunks.length - 1}  DB ${SYMBOLS.expect} .. DB ${SYMBOLS.expect + chunks.length - 1}`;

    return `// Test of Valve_Proc for ${title}.
// Generated by tools/gen_tester.js from valve_state.schematex.
// Do not edit, generate it again.
//
// ${setup}
//
// Call "Valve_Tester" in OB1. It runs ${CASES_PER_CYCLE} cases per cycle, ${total} cases in all,
// then sets "Valve_Test_Result".done. The test passed when all_passed is TRUE.
// Set "Valve_Test_Result".restart to TRUE to run it again.
//
// A case is a state and a case number k within the state. k is decoded into the
// values of the case as make_case() in tools/valve_machine.js does. Each case
// runs Valve_Proc for one cycle and compares the values after it with the
// expect array of its DB, encoded as described there.
// A case in which a timer runs out takes two cycles. The first one arms the
// timers: it runs a cycle in UNKNOWN, which stops them, and one in STOPPING,
// which starts them, with signal_time and action_time of the case
// (${TIME_SHORT} ms for a timer that runs out). The case runs in a later cycle,
// ${ARM_WAIT} ms after arming, so the timers have run out.${portal ? '' : `
// Before it, one more call in STOPPING lets the timers take that in: an SFB TON
// updates Q only when it is called, and Valve_Proc reads Q before calling it.`}

${inst_db}

${result_db}

// Expected values after every case, as a WORD:
//   bits 0..6 state, bit 7 open_action, bit 8 close_action, bit 9 stop_action,
//   bit 10 control_action, bit 11 action_success, bit 12 action_error,
//   bit 13 dir_open, bit 14 stop_by_cmd, bit 15 the timers are restarted
//   (only in a moving state). Elements not assigned are ${hex(0)}.

${expect_dbs}

${fc_head}

BEGIN
IF ${R}.restart THEN
  ${R}.restart := FALSE;
  ${R}.done := FALSE;
  ${R}.all_passed := FALSE;
  ${R}.case_count := 0;
  ${R}.fail_count := 0;
  ${R}.first_fail := -1;
  ${R}.first_state := 0;
  ${R}.first_case := 0;
  ${R}.first_expect := ${hex(0)};
  ${R}.first_actual := ${hex(0)};
  ${R}.next_state := 0;
  ${R}.state_case := 0;
  ${R}.armed := FALSE;${restart_reset}
END_IF;

${L('n')} := 0;
WHILE NOT ${R}.done AND ${L('n')} < ${L('CASES_PER_CYCLE')} DO
  CASE ${R}.next_state OF
${state_case}
${else_}
      ${L('code')} := 0;
      ${L('count')} := 0;
      ${L('flag_n')} := 1;
      ${L('event_n')} := 1;
  END_CASE;

  // decode the case, as make_case() in tools/valve_machine.js
  ${L('k')} := ${R}.state_case;
  ${L('rest')} := ${L('k')};
  ${L('event_i')} := ${L('rest')} MOD ${L('event_n')};
  ${L('rest')} := ${L('rest')} / ${L('event_n')};
  ${L('flag_i')} := ${L('rest')} MOD ${L('flag_n')};
  ${L('rest')} := ${L('rest')} / ${L('flag_n')};
  ${L('vp_i')} := ${L('rest')} MOD ${VP_RAWS.length};
  ${L('rest')} := ${L('rest')} / ${VP_RAWS.length};
  ${L('mode_i')} := ${L('rest')} MOD ${MODES.length};
  ${L('rest')} := ${L('rest')} / ${MODES.length};
  ${L('op_i')} := ${L('rest')} MOD ${SIDES.length};
  ${L('cp_i')} := ${L('rest')} / ${SIDES.length};
  // SIDES: [wired, signal] = [TRUE, FALSE], [TRUE, TRUE], [FALSE, FALSE]
  ${L('in_CP_wired')} := ${L('cp_i')} < 2;
  ${L('in_CP')} := ${L('cp_i')} = 1;
  ${L('in_OP_wired')} := ${L('op_i')} < 2;
  ${L('in_OP')} := ${L('op_i')} = 1;
  // MODES: [remote, error] = [TRUE, FALSE], [FALSE, FALSE], [TRUE, TRUE]
  ${L('in_remote')} := ${L('mode_i')} <> 1;
  ${L('in_error')} := ${L('mode_i')} = 2;
  CASE ${L('vp_i')} OF
${vp_case}
${else_}
      ${L('raw')} := 0;
  END_CASE;
  ${L('timer_i')} := 0;
  ${L('delta_i')} := 0;
  IF NOT (${moving}) THEN
    CASE ${L('event_i')} OF
${cmd_case}
${else_}
      ${L('cmds')} := 0;
    END_CASE;
  ELSIF ${L('event_i')} < ${COMMAND_SETS.length - 1} THEN
    CASE ${L('event_i')} + 1 OF
${cmd_case}
${else_}
      ${L('cmds')} := 0;
    END_CASE;
  ELSE
    ${L('cmds')} := 0;
    ${L('timer_i')} := (${L('event_i')} - ${COMMAND_SETS.length - 1}) / ${LAST_DELTAS.length};
    ${L('delta_i')} := (${L('event_i')} - ${COMMAND_SETS.length - 1}) MOD ${LAST_DELTAS.length};
  END_IF;
  CASE ${L('timer_i')} OF
${timer_times}
${else_}
      ${L('t_signal')} := ${L('TIME_LONG')};
      ${L('t_action')} := ${L('TIME_LONG')};
  END_CASE;
  CASE ${L('delta_i')} OF
${delta_case}
${else_}
      ${L('delta')} := 0.0;
  END_CASE;
  ${L('timed')} := ${L('timer_i')} > 0;
  // VP of the case, as Valve_Proc computes it
  IF ${L('raw')} = -32768 THEN
    ${L('pos')} := -100.0;
  ELSE
    ${L('pos')} := INT_TO_REAL(${L('raw')}) * 100.0 / 27648.0 + 0.0;
  END_IF;

  IF ${L('timed')} AND NOT ${R}.armed THEN
    // Arm the timers and run the case in a later cycle.
    ${clear_cmds}
    ${T}.state := ${STATES.UNKNOWN};
    ${call(idle_args)}
    ${clear_cmds}
    ${T}.state := ${STATES.STOPPING};
    ${call(idle_args)}
    ${R}.armed := TRUE;
    ${arm_start}
    EXIT;
  END_IF;
  IF ${L('timed')} THEN
    // wait until the timers have run out
    ${arm_check}${refresh}
  END_IF;

  // the state and the values retained from the previous cycle
  ${T}.state := ${L('code')};
  ${T}.last_VP := ${L('pos')} + ${L('delta')};
  IF ${L('code')} = ${STATES.POSITIONING} THEN
    ${T}.dir_open := ${L('flag_i')} = 1;
  ELSE
    ${T}.dir_open := ${L('k')} MOD 11 MOD 2 = 1;
  END_IF;
  IF ${L('code')} = ${STATES.STOPPING} THEN
    ${T}.stop_by_cmd := ${L('flag_i')} = 1;
  ELSE
    ${T}.stop_by_cmd := ${L('k')} MOD 13 MOD 2 = 1;
  END_IF;
  ${T}.control_action := ${L('k')} MOD 7 MOD 2 = 1;
  ${T}.action_success := ${L('k')} MOD 5 MOD 2 = 1;
  ${T}.action_error := NOT ${T}.action_success;
  // COMMANDS: bit 0 stop_CMD, bit 1 open_CMD, bit 2 close_CMD, bit 3 position_CMD
  ${L('cmd_stop')} := ${L('cmds')} MOD 2 = 1;
  ${L('cmd_open')} := ${L('cmds')} / 2 MOD 2 = 1;
  ${L('cmd_close')} := ${L('cmds')} / 4 MOD 2 = 1;
  ${L('cmd_position')} := ${L('cmds')} / 8 MOD 2 = 1;
  ${call(case_args)}

  ${L('chunk')} := -1;
${chunk_of}
  CASE ${L('chunk')} OF
${read_expect}
${else_}
      ${L('expect')} := ${hex(0xFFFF)};
  END_CASE;
  ${L('actual')} := INT_TO_WORD(${T}.state) AND ${hex(0x7F)};
${actual_bits}
  // the timers of a moving state are restarted when both were called last with IN := FALSE
  IF (${moving_after}) AND NOT ${T}.signal_TON.IN AND NOT ${T}.action_TON.IN THEN
    ${L('actual')} := ${L('actual')} OR ${hex(0x8000)};
  END_IF;
  // the commands are reset
  IF ${L('cmd_stop')} OR ${L('cmd_open')} OR ${L('cmd_close')} OR ${L('cmd_position')} THEN
    ${L('actual')} := ${hex(0xFFFF)};
  END_IF;

  IF ${L('actual')} <> ${L('expect')} THEN
    IF ${R}.fail_count = 0 THEN
      ${R}.first_fail := ${R}.case_count;
      ${R}.first_state := ${L('code')};
      ${R}.first_case := ${L('k')};
      ${R}.first_expect := ${L('expect')};
      ${R}.first_actual := ${L('actual')};
    END_IF;
    ${R}.fail_count := ${R}.fail_count + 1;
  END_IF;
  IF ${L('timed')} THEN
    // stop the short timers, so that they do not run out in the next case
    ${R}.armed := FALSE;${disarm}
    ${L('t_signal')} := ${L('TIME_LONG')};
    ${L('t_action')} := ${L('TIME_LONG')};
    ${clear_cmds}
    ${T}.state := ${STATES.UNKNOWN};
    ${call(idle_args)}
  END_IF;
  ${R}.case_count := ${R}.case_count + 1;
  ${L('n')} := ${L('n')} + 1;

  // the next case
  ${R}.state_case := ${R}.state_case + 1;
  IF ${R}.state_case >= ${L('count')} THEN
    ${R}.state_case := 0;
    ${R}.next_state := ${R}.next_state + 1;
    IF ${R}.next_state >= ${L('STATE_COUNT')} THEN
      ${R}.done := TRUE;
      ${R}.all_passed := ${R}.fail_count = 0
        AND ${R}.case_count = ${L('CASE_TOTAL')};
    END_IF;
  END_IF;
END_WHILE;
${R}.in_progress := NOT ${R}.done;
END_FUNCTION
`;
}

Deno.mkdirSync(new URL(OUT_DIR, root), { recursive: true });

for (const [platform, title] of [['step7', 'Step 7'], ['pcs7', 'PCS7'], ['portal', 'TIA Portal (S7-1200 or S7-1500)']]) {
    const name = `${OUT_DIR}Valve_Test(${platform}).scl`;
    write_scl(name, source(platform, title), platform);
    console.log(`${name}: ${total} cases in ${chunks.length} DBs`);
}

for (const [platform, title] of [['step7', 'Step 7'], ['pcs7', 'PCS7'], ['portal', 'TIA Portal (S7-1200 or S7-1500)']]) {
    const name = `${OUT_DIR}Valve_Loop_Test(${platform}).scl`;
    write_scl(name, loop_source(platform, title, SYMBOLS), platform);
    console.log(`${name}: ${RUNS.length} runs, ${STEPS.length} steps`);
}

// Step 7 symbol table in the fixed-width format of src/symbols.js in S7_SCL_Gen:
// 126,<name 23> <block 4><number 5><bit 2> <type 4><number 5> <comment 80>, CRLF
const symbol = (name, [block, no], [type, type_no], comment) => '126,' + name.padEnd(23) + ' '
    + block.padEnd(4) + String(no).padStart(5) + '  ' + ' '
    + type.padEnd(4) + String(type_no).padStart(5) + ' ' + comment.padEnd(80);
const asc = [
    symbol('Valve_Proc', ['FB', SYMBOLS.valve_proc], ['FB', SYMBOLS.valve_proc], 'VALVE main AI FB'),
    symbol('Valve_EMLT', ['FB', SYMBOLS.emulator], ['FB', SYMBOLS.emulator], 'valve emulator'),
    symbol('Valve_Tester', ['FC', SYMBOLS.test], ['FC', SYMBOLS.test], 'Valve_Proc test'),
    symbol('Valve_Test', ['DB', SYMBOLS.inst], ['FB', SYMBOLS.valve_proc], 'Valve_Proc instance for the test'),
    symbol('Valve_Test_Result', ['DB', SYMBOLS.result], ['DB', SYMBOLS.result], 'Valve_Proc test result'),
    ...chunks.map((c, i) => symbol(expect_name(i), ['DB', SYMBOLS.expect + i], ['DB', SYMBOLS.expect + i],
        `Valve_Proc test expectations of state ${c.code} from case ${c.first}`)),
    symbol('Valve_Loop_Tester', ['FC', SYMBOLS.loop_test], ['FC', SYMBOLS.loop_test], 'Valve_Proc closed-loop test'),
    symbol('Valve_Loop_Inst', ['DB', SYMBOLS.loop_inst], ['FB', SYMBOLS.valve_proc], 'Valve_Proc instance for the closed-loop test'),
    symbol('Valve_Loop_EMLT', ['DB', SYMBOLS.loop_emulator], ['FB', SYMBOLS.emulator], 'valve emulator instance for the closed-loop test'),
    symbol('Valve_Loop_Result', ['DB', SYMBOLS.loop_result], ['DB', SYMBOLS.loop_result], 'Valve_Proc closed-loop test result'),
];
const asc_name = `${OUT_DIR}symbols.asc`;
Deno.writeTextFileSync(new URL(asc_name, root), asc.map(l => l + '\r\n').join(''));
console.log(`${asc_name}: ${asc.length} symbols`);

// ---- copies of Valve_Proc ----
// The sources of Valve_Proc are kept as UTF-8 with LF line endings.
for (const platform of Object.keys(ENCODINGS)) {
    const scl_name = `Valve_Proc(${platform}).scl`;
    write_scl(OUT_DIR + scl_name, Deno.readTextFileSync(new URL(scl_name, root)), platform);
    console.log(`${OUT_DIR}${scl_name}: copied`);
}

// ---- copies of the valve emulator ----
// Kept in tools/ as UTF-8 with LF line endings, like Valve_Proc.
for (const platform of ['step7', 'portal']) {
    const scl_name = `Valve_EMLT(${platform}).scl`;
    write_scl(OUT_DIR + scl_name, Deno.readTextFileSync(new URL('tools/' + scl_name, root)), platform);
    console.log(`${OUT_DIR}${scl_name}: copied`);
}
