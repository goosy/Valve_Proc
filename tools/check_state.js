// Check that the SCL files implement valve_state.schematex.
//
// Usage: deno task check
//
// Every case of valve_machine.js cases() is run for one PLC cycle, once through
// the state machine file and once through each SCL file, and the values after
// the cycle are compared. The exit code is 1 when they differ or when a
// transition of the state machine is never taken.
//
// Limits: the SCL is translated to JavaScript with regular expressions, so only
// the constructs used today are understood (CASE, IF/ELSIF/ELSE, AND/OR/NOT,
// the TON calls with IN and PT). Declarations are not checked, and the timers
// are reduced to the inputs signal_over and overtime. Compiling and the PLC test
// cover the rest.

import { STATES, MOVING_STATES, COMMANDS, read, state_name, cases, parse_machine, run_machine } from './valve_machine.js';

const VARIANTS = ['step7', 'portal', 'pcs7'];
// compared after the cycle
const OUTPUTS = [
    'state', 'open_action', 'close_action', 'stop_action', 'control_action', 'action_success', 'action_error',
    'action', 'valve_error', 'VP_error', 'VP', 'dir_open', 'stop_by_cmd', 'fully_open', 'fully_closed', 'middle',
];

function load_scl(variant) {
    let body = read(`Valve_Proc(${variant}).scl`);
    body = body.slice(body.indexOf('\nBEGIN') + 6, body.indexOf('END_FUNCTION_BLOCK'))
        .replace(/\/\/.*/g, '').replace(/#/g, '');
    body = body
        .replace(/(\w+)_TON\(\s*IN := ([^]*?),\s*PT := \w+\);/g, (_, t, e) => `ton_call('${t}', ${e});`)
        .replace(/CASE (\w+) OF/g, 'switch($1){case -1:')
        .replace(/END_CASE;/g, 'break;}')
        .replace(/^\s+([A-Z_]+): *$/gm, 'break;case $1:')
        .replace(/<>/g, '!==')
        .replace(/:=/g, '@A').replace(/(?<![!=<>])=(?!=)/g, '===').replace(/@A/g, '=')
        .replace(/\bEND_IF;/g, '}')
        .replace(/\bELSIF\b([^]*?)\bTHEN\b/g, '} else if($1){')
        .replace(/\bELSE\b/g, '} else {')
        .replace(/\bIF\b([^]*?)\bTHEN\b/g, 'if($1){')
        .replace(/\bAND\b/g, '&&').replace(/\bOR\b/g, '||').replace(/\bNOT\b/g, '!')
        .replace(/\bTRUE\b/g, 'true').replace(/\bFALSE\b/g, 'false');
    try {
        return new Function('d', 'consts', 'ton_call', `with(d){with(consts){${body}}}`);
    } catch (e) {
        throw Error(`cannot translate Valve_Proc(${variant}).scl: ${e.message}`);
    }
}

const CONSTS = {
    ...STATES, S7_AI_MIN: -32768, S7_AI_MAX: 32767, ZERO: 0.0, SPAN: 100.0, INVALID_VALUE: -100.0,
};
// temporary and other variables the SCL needs to exist
const TEMPS = Object.fromEntries([
    'moving', 'at_open', 'at_close', 'open_known', 'close_known', 'fault', 'blocked', 'in_zone', 'passed',
    'stalled', 'moved', 'signal_over', 'overtime', 'cmd_taken', 'entered', 'settle', 'curr_state',
    'VP_ok', 'fully_open', 'fully_closed', 'middle',
    'open_action', 'close_action', 'stop_action', 'valve_error', 'VP_error', 'action',
].map(n => [n, false]));

// The TONs hold the result of the previous cycle, which ran in the state of the
// case: signal_over and overtime of the case if it is a moving state, FALSE
// otherwise. Each TON must be called once; a call with IN := FALSE that leaves a
// moving state restarts it.
function run_scl(fn, input) {
    const moving = MOVING_STATES.includes(input.state);
    const data = {
        ...TEMPS, ...input, position: 0, VP: 0,
        zero_raw: 0, span_raw: 27648, overflow_SP: 28000, underflow_SP: -500, VP_SP: 50.0, FT_zone: 0.5,
        signal_TON: { Q: moving && input.signal_over }, action_TON: { Q: moving && input.overtime },
    };
    const calls = { signal: [], action: [] };
    fn(data, CONSTS, (timer, on) => calls[timer].push(on));
    const moving_after = MOVING_STATES.includes(data.state);
    const restarted = { signal: moving_after && calls.signal[0] === false, action: moving_after && calls.action[0] === false };
    return {
        ...data, restart: restarted.signal && restarted.action, half_restart: restarted.signal !== restarted.action,
        bad_ton_calls: calls.signal.length !== 1 || calls.action.length !== 1,
    };
}

const machine = parse_machine();
const taken = new Set();
let failed = false;
const fmt = v => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v;
for (const variant of VARIANTS) {
    const fn = load_scl(variant);
    let count = 0;
    const differences = {};
    for (const input of cases()) {
        count++;
        const expected = run_machine(machine, input, taken), actual = run_scl(fn, input);
        const keys = OUTPUTS.filter(k => typeof expected[k] === 'number'
            ? Math.abs(expected[k] - actual[k]) > 1e-3 : expected[k] !== actual[k]);
        if (MOVING_STATES.includes(expected.state) && expected.restart !== actual.restart) keys.push('restart');
        if (actual.half_restart) keys.push('half_restart');
        if (actual.bad_ton_calls) keys.push('bad_ton_calls');
        const cmds = COMMANDS.filter(c => actual[c]);
        if (cmds.length) keys.push('commands_not_reset');
        if (expected.restart && Math.abs(expected.last_VP - actual.last_VP) > 1e-3) keys.push('last_VP');
        if (!keys.length) continue;
        const key = `${state_name(input.state)}: `
            + keys.map(k => `${k} expected=${fmt(expected[k])} scl=${fmt(actual[k])}`).join(', ');
        (differences[key] ??= { count: 0, example: input }).count++;
    }
    const n = Object.keys(differences).length;
    console.log(`${variant}: ${count} cases, ${n} differences`);
    for (const [key, { count, example }] of Object.entries(differences)) {
        const e = Object.entries(example).filter(([k, v]) => v === true || (typeof v === 'number' && k !== 'state'))
            .map(([k, v]) => v === true ? k : `${k}=${fmt(v)}`).join(' ');
        console.log(`  ${key} (${count}x, e.g. ${e})`);
    }
    if (n) failed = true;
}
for (const list of Object.values(machine.transitions)) for (const t of list) {
    if (taken.has(t)) continue;
    console.log('never taken:', t.line);
    failed = true;
}
Deno.exitCode = failed ? 1 : 0;
