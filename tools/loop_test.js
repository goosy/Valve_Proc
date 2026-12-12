// The closed-loop test of Valve_Proc: the scenarios and the SCL text.
//
// Used by gen_tester.js, which writes s7pro/Valve_Loop_Test(*).scl. The design
// of the test is written into the header of the generated SCL (see header()),
// so that it can be read where the test runs.

import { STATES } from './valve_machine.js';

// ---- parameters ----

const EMLT_DURATION = 5500;  // full stroke time of the emulator (ms): 10 ms per step of 50 raw
const SIGNAL_TIME = 500;     // signal_time of Valve_Proc (ms)
const ACTION_TIME = 30000;   // action_time of Valve_Proc (ms), longer than any stroke
const MOVE_TIMEOUT = 20000;  // time limit of a step that waits for a condition (ms)
const SETUP_TIMEOUT = 2000;  // time limit of the setup step (ms)
const FULL_RAW = 27648;
const HALF_RAW = 13824;

// ---- scenarios ----
//
// A scenario runs with every wiring of wires (the mode of the emulator,
// 2 = WIRE_2, ...). It starts with a setup step, generated from setup:
//   emlt   values of the emulator instance; defaults: position 0 (closed),
//          opening and closing FALSE, ENOpen ENClose ENStop ENVP remote TRUE,
//          error FALSE, duration EMLT_DURATION, mode the wiring
//   proc   values of the Valve_Proc instance; defaults: CP_wired OP_wired TRUE,
//          VP_SP 50.0, FT_zone 0.5, signal_time SIGNAL_TIME, action_time ACTION_TIME
//   start  the state Valve_Proc settles in after a restart (default CLOSED)
// The setup writes the values, restarts Valve_Proc (state UNKNOWN,
// control_action and the result flags FALSE) and waits for start.
//
// Each step then has:
//   note   what the step does, for the comments
//   cmd    a command to give: stop, open, close or position
//   emlt, proc  values to write into the instances, before the cycle
//   until  the condition that ends the step, or
//   wait   a time (ms) that ends the step
//   timeout  time limit of until (default MOVE_TIMEOUT); running out fails the step
//   seen   a condition that must hold in at least one cycle of the step
//   never  a condition that must not hold in any cycle of the step
//   check  a condition that must hold when the step ends
// A condition is an object: name: value for a value of Valve_Proc (emlt.name
// for one of the emulator), with a state name for state, TRUE or FALSE for a
// BOOL and [low, high] for a REAL range.

const STOPPED_CLEAN = { open_action: false, close_action: false, stop_action: false, action: false };

export const SCENARIOS = [
    {
        title: 'a restart at 0 % settles in CLOSED',
        steps: [{
            note: 'stay still', wait: 1000,
            check: { state: 'CLOSED', ...STOPPED_CLEAN, control_action: false },
        }],
    },
    {
        title: 'open from CLOSED',
        steps: [{
            note: 'open_CMD', cmd: 'open', until: { state: 'OPENED' }, seen: { state: 'OPENING' },
            check: { ...STOPPED_CLEAN, control_action: true, action_success: true, action_error: false, VP: [99.5, 100.0] },
        }],
    },
    {
        title: 'close from OPENED',
        setup: { emlt: { position: FULL_RAW }, start: 'OPENED' },
        steps: [{
            note: 'close_CMD', cmd: 'close', until: { state: 'CLOSED' }, seen: { state: 'CLOSING' },
            check: { ...STOPPED_CLEAN, control_action: false, action_success: true, action_error: false, VP: [0.0, 0.5] },
        }],
    },
    {
        title: 'position from CLOSED to 50 %: the valve stops at the target',
        steps: [{
            note: 'position_CMD with VP_SP 50', cmd: 'position', proc: { VP_SP: 50.0 },
            until: { state: 'STOPED' }, seen: { stop_action: true },
            check: { ...STOPPED_CLEAN, action_success: true, action_error: false, VP: [49.5, 50.5] },
        }, {
            note: 'the valve stays at the target', wait: 2000,
            check: { state: 'STOPED', ...STOPPED_CLEAN, VP: [49.5, 50.5], 'emlt.opening': false, 'emlt.closing': false },
        }],
    },
    {
        title: 'position from 50 % to 30 % (closing direction)',
        setup: { emlt: { position: HALF_RAW }, start: 'STOPED' },
        steps: [{
            note: 'position_CMD with VP_SP 30', cmd: 'position', proc: { VP_SP: 30.0 },
            until: { state: 'STOPED' }, seen: { close_action: true },
            check: { ...STOPPED_CLEAN, action_success: true, action_error: false, VP: [29.5, 30.5] },
        }, {
            note: 'the valve stays at the target', wait: 1000,
            check: { state: 'STOPED', VP: [29.5, 30.5], 'emlt.opening': false, 'emlt.closing': false },
        }],
    },
    {
        title: 'stop_CMD while opening',
        steps: [{
            note: 'open_CMD, up to 30 %', cmd: 'open', until: { VP: [30.0, 100.0] }, check: { state: 'OPENING' },
        }, {
            note: 'stop_CMD', cmd: 'stop', until: { state: 'STOPED' }, seen: { stop_action: true },
            check: { ...STOPPED_CLEAN, action_success: true, action_error: false, VP: [30.0, 31.0] },
        }],
    },
    {
        title: 'close_CMD while opening: direct reversal, without a stop',
        steps: [{
            note: 'open_CMD, up to 30 %', cmd: 'open', until: { VP: [30.0, 100.0] }, check: { state: 'OPENING' },
        }, {
            note: 'close_CMD', cmd: 'close', until: { state: 'CLOSED' }, seen: { state: 'CLOSING' },
            never: { stop_action: true },
            check: { ...STOPPED_CLEAN, action_success: true, action_error: false, VP: [0.0, 0.5] },
        }],
    },
    {
        title: 'VP_SP moved behind the valve while positioning: passed, fail',
        steps: [{
            note: 'position_CMD with VP_SP 70, up to 40 %', cmd: 'position', proc: { VP_SP: 70.0 },
            until: { VP: [40.0, 100.0] }, check: { state: 'POSITIONING' },
        }, {
            note: 'VP_SP 20, no command', proc: { VP_SP: 20.0 },
            until: { state: 'STOPED' }, seen: { stop_action: true },
            check: { ...STOPPED_CLEAN, action_success: false, action_error: true, VP: [40.0, 41.0] },
        }],
    },
    {
        title: 'the open coil has no effect: stalled, fail',
        setup: { emlt: { ENOpen: false } },
        steps: [{
            note: 'open_CMD', cmd: 'open', until: { state: 'CLOSED' }, seen: { stop_action: true },
            check: { ...STOPPED_CLEAN, action_success: false, action_error: true },
        }],
    },
    {
        title: 'the stroke takes longer than action_time: overtime, fail',
        setup: { emlt: { duration: 55000 }, proc: { signal_time: 1000, action_time: 3000 } },
        steps: [{
            note: 'open_CMD', cmd: 'open', until: { state: 'STOPED' }, seen: { stop_action: true },
            check: { ...STOPPED_CLEAN, action_success: false, action_error: true, VP: [0.5, 10.0] },
        }],
    },
    {
        title: 'local mode while opening: cancelled at once, the state is unknown',
        steps: [{
            note: 'open_CMD, up to 30 %', cmd: 'open', until: { VP: [30.0, 100.0] }, check: { state: 'OPENING' },
        }, {
            note: 'the emulator goes local', emlt: { remote: false },
            until: { state: 'UNKNOWN' }, timeout: 1000, never: { stop_action: true },
            check: { ...STOPPED_CLEAN, action_success: false, action_error: false, VP: [30.0, 31.0] },
        }],
    },
    {
        title: 'valve error while opening: stopped, the stop is not cancelled',
        steps: [{
            note: 'open_CMD, up to 30 %', cmd: 'open', until: { VP: [30.0, 100.0] }, check: { state: 'OPENING' },
        }, {
            note: 'the emulator reports an error', emlt: { error: true },
            until: { state: 'STOPED' }, seen: { stop_action: true },
            check: { ...STOPPED_CLEAN, valve_error: true, action_success: false, action_error: false, VP: [30.0, 31.0] },
        }],
    },
    {
        title: 'no valve position: open by the limit switch, position_CMD refused',
        setup: { emlt: { ENVP: false } },
        steps: [{
            note: 'open_CMD', cmd: 'open', until: { state: 'OPENED' },
            check: { ...STOPPED_CLEAN, VP_error: true, action_success: true, action_error: false },
        }, {
            note: 'position_CMD with VP_SP 50', cmd: 'position', proc: { VP_SP: 50.0 }, wait: 1000,
            never: { action: true },
            check: { state: 'OPENED', ...STOPPED_CLEAN },
        }],
    },
    {
        title: 'no limit switches: the ends from the valve position',
        setup: { proc: { CP_wired: false, OP_wired: false } },
        steps: [{
            note: 'open_CMD', cmd: 'open', until: { state: 'OPENED' },
            check: { ...STOPPED_CLEAN, action_success: true, action_error: false, VP: [99.5, 100.0] },
        }, {
            note: 'close_CMD', cmd: 'close', until: { state: 'CLOSED' },
            check: { ...STOPPED_CLEAN, action_success: true, action_error: false, VP: [0.0, 0.5] },
        }],
    },
    {
        title: 'no limit switches and no valve position: overtime to UNKNOWN',
        setup: { emlt: { ENVP: false }, proc: { CP_wired: false, OP_wired: false, action_time: 3000 }, start: 'UNKNOWN' },
        steps: [{
            note: 'open_CMD', cmd: 'open', until: { state: 'UNKNOWN' }, seen: { state: 'OPENING' },
            check: { ...STOPPED_CLEAN, action_success: false, action_error: false },
        }],
    },
    {
        title: 'one control output: open and close by control_action',
        wires: [1],
        steps: [{
            note: 'open_CMD', cmd: 'open', until: { state: 'OPENED' },
            check: { control_action: true, action_success: true, action_error: false, VP: [99.5, 100.0] },
        }, {
            note: 'close_CMD', cmd: 'close', until: { state: 'CLOSED' },
            check: { control_action: false, action_success: true, action_error: false, VP: [0.0, 0.5] },
        }],
    },
];

// The runs: every scenario with every wiring, numbered from 1, and the steps of
// all runs in one list, the setup step first in each run.
const WIRE_NAMES = { 1: 'WIRE_1', 2: 'WIRE_2', 3: 'WIRE_3' };
export const RUNS = SCENARIOS.flatMap(s => (s.wires ?? [2, 3]).map(wire => ({ ...s, wire })));
RUNS.forEach((r, i) => r.no = i + 1);

function setup_step(run) {
    const setup = run.setup ?? {};
    return {
        note: `setup: ${WIRE_NAMES[run.wire]}, restart, wait for ${setup.start ?? 'CLOSED'}`,
        setup: true,
        emlt: {
            position: 0, opening: false, closing: false, ENOpen: true, ENClose: true, ENStop: true, ENVP: true,
            remote: true, error: false, duration: EMLT_DURATION, mode: run.wire, ...setup.emlt,
        },
        proc: {
            CP_wired: true, OP_wired: true, VP_SP: 50.0, FT_zone: 0.5, signal_time: SIGNAL_TIME, action_time: ACTION_TIME,
            ...setup.proc,
            state: STATES.UNKNOWN, control_action: false, action_success: false, action_error: false,
        },
        until: { state: setup.start ?? 'CLOSED' },
        timeout: SETUP_TIMEOUT,
    };
}

export const STEPS = RUNS.flatMap(run => [setup_step(run), ...run.steps]
    .map((step, sub) => ({ ...step, run, sub })));
STEPS.forEach((step, i) => {
    step.index = i;
    step.last = i + 1 === STEPS.length || STEPS[i + 1].run !== step.run;
});
const next_run_step = step => STEPS.findIndex(s => s.run.no === step.run.no + 1) === -1
    ? STEPS.length : STEPS.findIndex(s => s.run.no === step.run.no + 1);

// ---- SCL text ----

const REAL_NAMES = ['VP_SP', 'FT_zone', 'VP'];
const real = v => Number.isInteger(v) ? v.toFixed(1) : String(v);

export function loop_source(platform, title, symbols) {
    const portal = platform === 'portal';
    const L = name => portal ? `#${name}` : name;
    const word = w => portal ? `16#${w.toString(16).toUpperCase().padStart(4, '0')}` : `W#16#${w.toString(16).toUpperCase()}`;
    const R = '"Valve_Loop_Result"';
    const P = '"Valve_Loop_Inst"';
    const E = '"Valve_Loop_EMLT"';
    const else_ = portal ? '    ELSE' : '    ELSE:';

    const literal = (name, v) => typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE')
        : name === 'mode' ? word(v)
            : REAL_NAMES.includes(name) ? real(v) : String(v);
    const target = key => key.startsWith('emlt.') ? `${E}.${key.slice(5)}` : `${P}.${key}`;
    const condition = c => Object.entries(c).map(([key, v]) => {
        const t = target(key);
        if (key === 'state') return `${t} = ${STATES[v]}`;
        if (typeof v === 'boolean') return v ? t : `NOT ${t}`;
        return `${t} >= ${real(v[0])} AND ${t} <= ${real(v[1])}`;
    }).join(' AND ') || 'TRUE';
    const wrap = (text, indent) => {
        // break a long condition after AND
        const parts = text.split(' AND ');
        const lines = [];
        let line = '';
        for (const p of parts) {
            const next = line ? `${line} AND ${p}` : p;
            if (next.length > 90 && line) { lines.push(line); line = `AND ${p}`; } else line = next;
        }
        lines.push(line);
        return lines.join(`\n${indent}`);
    };

    // entry actions
    const entry_branches = STEPS.map(step => {
        const lines = [`    ${step.index}: // run ${step.run.no}, step ${step.sub}: ${step.note}`];
        for (const [name, v] of Object.entries(step.emlt ?? {})) lines.push(`      ${E}.${name} := ${literal(name, v)};`);
        for (const [name, v] of Object.entries(step.proc ?? {})) lines.push(`      ${P}.${name} := ${literal(name, v)};`);
        if (step.setup) {
            lines.push(`      ${R}.stop_CMD := FALSE; ${R}.open_CMD := FALSE; ${R}.close_CMD := FALSE; ${R}.position_CMD := FALSE;`);
        }
        if (step.cmd) lines.push(`      ${R}.${step.cmd}_CMD := TRUE;`);
        // a step without entry actions has no branch: Step 7 refuses an empty one
        return lines.length > 1 ? lines.join('\n') : null;
    }).filter(Boolean).join('\n');

    // step conditions
    const step_branches = STEPS.map(step => {
        const lines = [`    ${step.index}: // run ${step.run.no}, step ${step.sub}`];
        lines.push(`      ${L('run')} := ${step.run.no};`);
        lines.push(`      ${L('sub')} := ${step.sub};`);
        lines.push(`      ${L('skip')} := ${next_run_step(step)};`);
        lines.push(`      ${L('last')} := ${step.last ? 'TRUE' : 'FALSE'};`);
        if (step.wait !== undefined) {
            lines.push(`      ${L('time_limit')} := ${step.wait};`);
            lines.push(`      ${L('reached')} := ${L('elapsed')} >= ${step.wait};`);
        } else {
            lines.push(`      ${L('time_limit')} := ${step.timeout ?? MOVE_TIMEOUT};`);
            lines.push(`      ${L('reached')} := ${wrap(condition(step.until), '        ')};`);
        }
        if (step.seen) lines.push(`      IF ${wrap(condition(step.seen), '        ')} THEN\n        ${R}.seen := TRUE;\n      END_IF;`);
        else lines.push(`      ${R}.seen := TRUE;`);
        if (step.never) lines.push(`      IF ${wrap(condition(step.never), '        ')} THEN\n        ${R}.never := TRUE;\n      END_IF;`);
        lines.push(`      ${L('check_ok')} := ${wrap(condition(step.check ?? {}), '        ')};`);
        return lines.join('\n');
    }).join('\n');

    const result_fields = [
        ['restart', 'BOOL', '', 'set to TRUE to run the test again'],
        ['in_progress', 'BOOL', '', 'the test is running'],
        ['done', 'BOOL', '', 'all runs have ended'],
        ['all_passed', 'BOOL', '', 'done, and every run passed'],
        ['entered', 'BOOL', '', 'the entry actions of the current step are done'],
        ['seen', 'BOOL', '', 'the seen condition of the current step held in a cycle'],
        ['never', 'BOOL', '', 'the never condition of the current step held in a cycle'],
        ['stop_CMD', 'BOOL', '', 'commands of Valve_Proc'],
        ['open_CMD', 'BOOL', '', ''],
        ['close_CMD', 'BOOL', '', ''],
        ['position_CMD', 'BOOL', '', ''],
        ['step', 'INT', '', 'current step, counted over all runs'],
        ['passed_count', 'INT', '', 'runs passed'],
        ['fail_count', 'INT', '', 'runs failed'],
        ['first_run', 'INT', '', 'the first failed run, 0 for none'],
        ['first_step', 'INT', '', 'its failed step, 0 is the setup'],
        ['first_outcome', 'INT', '', 'how it failed: 2 time limit, 3 condition'],
        ['first_state', 'INT', '', 'state of Valve_Proc when it failed'],
        ['first_VP', 'REAL', '', 'VP when it failed'],
        ['outcome', `ARRAY[1..${RUNS.length}] OF INT`, '', 'per run: 0 not run, 1 passed, 2 time limit, 3 condition'],
        portal ? ['step_timer', 'TON_TIME', '', 'time since the current step began']
            : ['step_start', 'DINT', '', 'TIME_TCK when the current step began (ms)'],
    ];
    const ptype = t => ({ INT: 'Int', REAL: 'Real', DINT: 'DInt', BOOL: 'Bool' })[t]
        ?? t.replace('ARRAY', 'Array').replace(' OF INT', ' of Int');
    const result_decl = result_fields.map(([n, t, init, c]) => portal
        ? `      ${`${n} : ${ptype(t)}${init};`.padEnd(38)}${c ? `// ${c}` : ''}`.trimEnd()
        : `  ${`${n} : ${t}${init};`.padEnd(38)}${c ? `// ${c}` : ''}`.trimEnd()).join('\n');

    const temps = [
        ['elapsed', 'DINT', 'time since the current step began (ms)'],
        ['time_limit', 'DINT', 'time limit or wait of the current step (ms)'],
        ['run', 'INT', 'run of the current step'],
        ['sub', 'INT', 'number of the current step within its run'],
        ['skip', 'INT', 'first step of the next run'],
        ['reached', 'BOOL', 'the step ends: until holds, or wait has elapsed'],
        ['check_ok', 'BOOL', 'the check condition holds'],
        ['last', 'BOOL', 'the current step is the last one of its run'],
        ['outcome', 'INT', '1 passed, 2 time limit, 3 condition'],
    ];
    const temp_decl = temps.map(([n, t, c]) => portal
        ? `      ${`${n} : ${ptype(t)};`.padEnd(30)}// ${c}`
        : `  ${`${n} : ${t};`.padEnd(30)}// ${c}`).join('\n');

    const result_db = portal
        ? `DATA_BLOCK "Valve_Loop_Result"
TITLE = Valve_Proc closed-loop test result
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
        : `DATA_BLOCK "Valve_Loop_Result"
TITLE = 'Valve_Proc closed-loop test result'
AUTHOR : Goosy
FAMILY : GooLib
STRUCT
${result_decl}
END_STRUCT
BEGIN
END_DATA_BLOCK`;
    const inst_db = (name, fb) => portal
        ? `DATA_BLOCK "${name}"
{ S7_Optimized_Access := 'FALSE' }
VERSION : 0.1
NON_RETAIN
"${fb}"

BEGIN

END_DATA_BLOCK`
        : `DATA_BLOCK "${name}" "${fb}"
BEGIN
END_DATA_BLOCK`;

    const fc_head = portal
        ? `FUNCTION "Valve_Loop_Tester" : Void
TITLE = Valve_Proc closed-loop test
{ S7_Optimized_Access := 'TRUE' }
AUTHOR : Goosy
FAMILY : GooLib
VERSION : 1.0
   VAR_TEMP
${temp_decl}
   END_VAR

   VAR CONSTANT
      STEP_COUNT : Int := ${STEPS.length};
      RUN_COUNT : Int := ${RUNS.length};
   END_VAR`
        : `FUNCTION "Valve_Loop_Tester" : VOID
TITLE = 'Valve_Proc closed-loop test'
AUTHOR : Goosy
FAMILY : GooLib
VERSION : '1.0'

CONST
  STEP_COUNT := ${STEPS.length};
  RUN_COUNT := ${RUNS.length};
END_CONST

VAR_TEMP
${temp_decl}
END_VAR`;

    const timer_restart = portal
        ? `${R}.step_timer(IN := FALSE, PT := T#1h);\n  ${R}.step_timer(IN := TRUE, PT := T#1h);`
        : `${R}.step_start := TIME_TO_DINT(SFC64());`;
    const timer_read = portal
        ? `${R}.step_timer(IN := TRUE, PT := T#1h);\n  #elapsed := TIME_TO_DINT(${R}.step_timer.ET);`
        : `elapsed := TIME_TO_DINT(SFC64()) - ${R}.step_start;
  IF elapsed < 0 THEN // TIME_TCK wrapped
    elapsed := elapsed + 2147483647;
  END_IF;`;
    const emlt_args = [
        `HSO := ${P}.open_action, HSC := ${P}.close_action`,
        `HSS := ${P}.stop_action, HSR := ${P}.control_action`,
    ].join(',\n    ');
    const proc_args = [
        `CP := ${E}.CP AND ${P}.CP_wired, OP := ${E}.OP AND ${P}.OP_wired`,
        `remote := ${E}.RL, error := ${E}.ER, AI := ${E}.AI`,
        `close_CMD := ${R}.close_CMD, open_CMD := ${R}.open_CMD`,
        `position_CMD := ${R}.position_CMD, stop_CMD := ${R}.stop_CMD`,
    ].join(',\n    ');
    const emlt_call = portal ? `${E}(${emlt_args});` : `"Valve_EMLT".${E}(${emlt_args});`;
    const proc_call = portal ? `${P}(${proc_args});` : `"Valve_Proc".${P}(${proc_args});`;

    return `${header(platform, title, symbols)}
${inst_db('Valve_Loop_Inst', 'Valve_Proc')}

${inst_db('Valve_Loop_EMLT', 'Valve_EMLT')}

${result_db}

${fc_head}

BEGIN
IF ${R}.restart THEN
  ${R}.restart := FALSE;
  ${R}.done := FALSE;
  ${R}.all_passed := FALSE;
  ${R}.entered := FALSE;
  ${R}.step := 0;
  ${R}.passed_count := 0;
  ${R}.fail_count := 0;
  ${R}.first_run := 0;
  ${R}.first_step := 0;
  ${R}.first_outcome := 0;
  ${R}.first_state := 0;
  ${R}.first_VP := 0.0;
  FOR ${L('run')} := 1 TO ${L('RUN_COUNT')} DO
    ${R}.outcome[${L('run')}] := 0;
  END_FOR;
END_IF;

// entry actions of the step, in its first cycle
IF NOT ${R}.done AND NOT ${R}.entered THEN
  CASE ${R}.step OF
${entry_branches}
  END_CASE;
  ${R}.entered := TRUE;
  ${R}.seen := FALSE;
  ${R}.never := FALSE;
  ${timer_restart}
END_IF;

// the closed loop: the emulator with the outputs of the last cycle, then Valve_Proc
${emlt_call}
${proc_call}

IF NOT ${R}.done THEN
  ${timer_read}
  CASE ${R}.step OF
${step_branches}
${else_}
      ${L('run')} := 0;
      ${L('sub')} := 0;
      ${L('skip')} := ${L('STEP_COUNT')};
      ${L('last')} := TRUE;
      ${L('time_limit')} := 0;
      ${L('reached')} := TRUE;
      ${L('check_ok')} := FALSE;
  END_CASE;

  // the end of the step
  IF ${L('reached')} OR ${L('elapsed')} >= ${L('time_limit')} THEN
    IF NOT ${L('reached')} THEN
      ${L('outcome')} := 2;
    ELSIF ${L('check_ok')} AND ${R}.seen AND NOT ${R}.never THEN
      ${L('outcome')} := 1;
    ELSE
      ${L('outcome')} := 3;
    END_IF;
    ${R}.entered := FALSE;
    IF ${L('outcome')} <> 1 THEN
      IF ${R}.fail_count = 0 THEN
        ${R}.first_run := ${L('run')};
        ${R}.first_step := ${L('sub')};
        ${R}.first_outcome := ${L('outcome')};
        ${R}.first_state := ${P}.state;
        ${R}.first_VP := ${P}.VP;
      END_IF;
      IF ${L('run')} >= 1 AND ${L('run')} <= ${L('RUN_COUNT')} THEN
        ${R}.outcome[${L('run')}] := ${L('outcome')};
      END_IF;
      ${R}.fail_count := ${R}.fail_count + 1;
      ${R}.step := ${L('skip')};
    ELSIF ${L('last')} THEN
      ${R}.outcome[${L('run')}] := 1;
      ${R}.passed_count := ${R}.passed_count + 1;
      ${R}.step := ${L('skip')};
    ELSE
      ${R}.step := ${R}.step + 1;
    END_IF;
    IF ${R}.step >= ${L('STEP_COUNT')} THEN
      ${R}.done := TRUE;
      ${R}.all_passed := ${R}.fail_count = 0 AND ${R}.passed_count = ${L('RUN_COUNT')};
    END_IF;
  END_IF;
END_IF;
${R}.in_progress := NOT ${R}.done;
END_FUNCTION
`;
}

// The design of the test, as comments at the head of the SCL.
function header(platform, title, symbols) {
    const portal = platform === 'portal';
    const blocks = portal
        ? `// Before compiling, compile Valve_Proc(portal).scl and Valve_EMLT(portal).scl.
// The blocks are referenced by name and Portal assigns their numbers:
//   Valve_Proc            FB   the block under test
//   Valve_EMLT            FB   the valve emulator
//   Valve_Loop_Tester     FC   this test
//   Valve_Loop_Inst       DB   instance DB of Valve_Proc, used only by this test
//   Valve_Loop_EMLT       DB   instance DB of Valve_EMLT
//   Valve_Loop_Result     DB   the result`
        : `// Before compiling, compile Valve_Proc(${platform}).scl and Valve_EMLT(step7).scl, copy
// SFC 64 TIME_TCK from the Standard Library into the block folder and import
// the symbols of symbols.asc:
//   Valve_Proc            FB ${symbols.valve_proc}   the block under test
//   Valve_EMLT            FB ${symbols.emulator}   the valve emulator
//   Valve_Loop_Tester     FC ${symbols.loop_test}
//   Valve_Loop_Inst       DB ${symbols.loop_inst}   instance DB of Valve_Proc, used only by this test
//   Valve_Loop_EMLT       DB ${symbols.loop_emulator}   instance DB of Valve_EMLT
//   Valve_Loop_Result     DB ${symbols.loop_result}`;
    const runs = RUNS.map(r => `//   ${String(r.no).padStart(2)}  ${WIRE_NAMES[r.wire]}  ${r.title}`).join('\n');
    const steps = SCENARIOS.map((s, i) => {
        const lines = [`// ${i + 1}. ${s.title}`];
        const setup = s.setup ?? {};
        const values = Object.entries({ ...setup.emlt }).map(([k, v]) => `emulator ${k} ${literal_text(k, v)}`)
            .concat(Object.entries({ ...setup.proc }).map(([k, v]) => `Valve_Proc ${k} ${literal_text(k, v)}`));
        lines.push(`//    setup: ${values.length ? values.join(', ') + ', ' : ''}start in ${setup.start ?? 'CLOSED'}`);
        for (const step of s.steps) {
            const what = [step.note];
            if (step.until) what.push(`until ${describe_text(step.until)}`);
            if (step.wait !== undefined) what.push(`for ${step.wait} ms`);
            if (step.seen) what.push(`seen ${describe_text(step.seen)}`);
            if (step.never) what.push(`never ${describe_text(step.never)}`);
            if (step.check) what.push(`then ${describe_text(step.check)}`);
            lines.push(`//    - ${what.join('; ')}`);
        }
        return lines.join('\n');
    }).join('\n');
    return `// Closed-loop test of Valve_Proc for ${title}.
// Generated by tools/gen_tester.js from tools/loop_test.js.
// Do not edit, generate it again.
//
${blocks}
//
// Call "Valve_Loop_Tester" in OB1. It runs the runs below one after the other,
// 3 to 6 minutes in all, longer with a longer PLC cycle, then sets
// "Valve_Loop_Result".done. The test passed
// when all_passed is TRUE. outcome[n] tells how run n ended, first_run and the
// fields after it describe the first failure. Set restart to TRUE to run it again.
//
// Purpose
// The test of Valve_Test(*).scl checks every transition of the state machine in
// one cycle, with values written into the instance. This test connects Valve_Proc
// to an emulated valve and checks whole actions over many cycles: that the
// valve reaches the ends, stops at a position target and stays there (a
// three-wire valve that keeps moving after the target was the reason for the
// state machine), reverses, and handles the failures it can be given.
//
// Wiring
// Every cycle calls the emulator Valve_EMLT with the outputs Valve_Proc gave in
// the last cycle, then Valve_Proc with the outputs of the emulator:
//   Valve_Proc                    Valve_EMLT
//   AI                         <- AI
//   CP, OP                     <- CP, OP, each AND its CP_wired, OP_wired
//                                 (an unwired switch gives no signal)
//   remote, error              <- RL, ER
//   open_action, close_action  -> HSO, HSC
//   stop_action, control_action -> HSS, HSR
// The commands of Valve_Proc are fields of Valve_Loop_Result. The other inputs
// of both blocks are not given in the calls: the test writes them into the
// instance DBs, where they keep their values.
// The emulator runs as one of three wirings, its mode:
//   WIRE_1  one control output: HSR open (TRUE) or close (FALSE)
//   WIRE_2  two control outputs: the valve moves while HSO or HSC is TRUE
//   WIRE_3  three control outputs: HSO or HSC starts the valve, which keeps
//           moving until HSS, an end, or the other direction
// Failures are given by writing into the emulator: remote FALSE (local mode),
// ENOpen or ENClose FALSE (a coil without effect), ENVP FALSE (no valve
// position), the static error (valve error), a longer duration (a slow valve).
// Valve_Proc without limit switches is CP_wired and OP_wired FALSE.
//
// Timing
// The emulator moves 50 raw (0.18 %) per step and makes a full stroke of 553
// steps; duration ${EMLT_DURATION} ms gives about 10 ms per step plus up to two PLC
// cycles, so a stroke takes 5.5 s or more. Valve_Proc runs with signal_time
// ${SIGNAL_TIME} ms and action_time ${ACTION_TIME} ms unless a scenario says otherwise. A step
// that waits for a condition fails after ${MOVE_TIMEOUT} ms (the setup after ${SETUP_TIMEOUT} ms),
// which leaves room for slow PLC cycles. The emulator steps much slower than
// the PLC cycle, so Valve_Proc reacts to a target or an end before the next
// step, and the valve stops within one or two steps.
//
// Structure
// The test is a list of steps. Each run starts with a setup step: it writes
// the values of the run into both instances (defaults: emulator at 0 %, all
// enables TRUE, remote TRUE, no error; Valve_Proc with both switches wired,
// VP_SP 50.0, FT_zone 0.5), restarts Valve_Proc by writing state UNKNOWN (with
// control_action and the result flags FALSE) and waits until it settles. Each
// step writes its values and command in its first cycle, then ends when its
// until condition holds or its wait time has elapsed. It passes when it ended
// in time, its check condition holds at the end, its seen condition held in
// at least one cycle and its never condition in none. A failed step ends its
// run, and the test goes on with the next run.
// The expectations are written by hand for each scenario in tools/loop_test.js,
// not computed from the state machine: the one-cycle test covers the
// transitions, this test covers what a whole action leads to.
//
// Runs (n, wiring, scenario):
${runs}
//
// Scenarios. Each runs with WIRE_2 and WIRE_3 unless it names a wiring.
// VP is in %, states are names of the state constants of Valve_Proc.
${steps}
`;
}

function literal_text(name, v) {
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (REAL_NAMES.includes(name)) return real(v);
    return String(v);
}
function describe_text(c) {
    return Object.entries(c).map(([key, v]) => key === 'state' ? `state ${v}`
        : typeof v === 'boolean' ? (v ? key : `NOT ${key}`)
            : `${key} ${real(v[0])}..${real(v[1])}`).join(', ');
}
