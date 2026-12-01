// Step timings of the hourly sync, to find what makes it slow (some runs take six minutes and are stopped).
// timing_start(job) at the top of the run, then tick('step') after each step: how long it took since the last tick
// goes to a console line (the run's Cloud logs, under Executions) and to the script property timings:<job>:<hour
// the run started>, so the last day's runs are kept, one line each: "2026-12-01 08:46 360s: constants 1.2, …".
// Both are written as the run goes, so a run Apps Script stops shows how far it got. tick does nothing in other
// executions (no timing_start) and never stops a job.

const TIMING_MAX_CHARS = 8500;   // a script property holds 9 kB
var TIMING = null;

function timing_start(job){
  var now = Date.now();
  TIMING = {job: job, t0: now, last: now, steps: []};
}

function tick(step){
  if (!TIMING) return;
  try {
    var now = Date.now();
    var secs = (now - TIMING.last) / 1000;
    var total = Math.round((now - TIMING.t0) / 1000);
    TIMING.last = now;
    TIMING.steps.push(step + ' ' + secs.toFixed(1));
    console.log(TIMING.job + ': ' + step + ' took ' + secs.toFixed(1) + ' s (' + total + ' s in)');
    var d = new Date(TIMING.t0), hm = Utilities.formatDate(d, TZ, 'HH:mm');
    var line = Utilities.formatDate(d, TZ, 'yyyy-MM-dd') + ' ' + hm + ' ' + total + 's: ' + TIMING.steps.join(', ');
    PropertiesService.getScriptProperties().setProperty('timings:' + TIMING.job + ':' + hm.slice(0, 2), line.slice(0, TIMING_MAX_CHARS));
  } catch (err) {
    Logger.log('timing: ' + err);
  }
}
