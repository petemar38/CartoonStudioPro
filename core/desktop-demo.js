// Scripted "LLM replies" for the desktop demo, in the same shape as
// core/demo-script.js: what a model would send, in one of the supported wire
// formats, pushed through the same stream parser, director, performer and
// stage as a live model. Nothing here is special-cased by the app.
//
// Every scene acts on the window called "demo": the app opens a small window of
// its own for the demo (a real window, but his), so the demo never touches
// anything of the user's and behaves the same on every machine.

/** How far the demo pushes its window, in pixels, when there is room (he is 230 pixels tall by default). */
export const DEMO_PUSH = 240;

/**
 * The scenes for a given lay-out of the stage.
 * @param options {
 *   direction  which way the window is pushed first: -1 = to the left (the default: the app's window, where
 *              he starts, sits at the right-hand side of the screen), 1 = to the right
 *   distance   how far, in pixels
 * }
 */
export function desktopScenes({ direction = -1, distance = DEMO_PUSH } = {}) {
  const away = (direction >= 0 ? 1 : -1) * Math.max(1, Math.round(Math.abs(distance)));
  return [
    {
      id: 'desk-push',
      stage: true,
      title: 'Desktop: push a window (hands on its edge, in step)',
      prompt: 'That window is in the way.',
      reply: {
        reasoning: `Walk over, brace against its edge and push it to the ${away < 0 ? 'left' : 'right'}.`,
        reasoningStyle: 'field',
        beatStyle: 'tool_calls',
        beats: [
          { say: 'Let me get that out of the way.', face: 'focused', act: { do: 'push', window: 'demo', by: away } },
          { say: 'There. Much better.', face: 'happy', motions: [{ part: 'hands', reach: 'hip', at: 0, dur: 0.5, hold: 'beat' }] },
        ],
      },
    },
    {
      id: 'desk-climb',
      stage: true,
      title: 'Desktop: climb the side, sit on the title bar, swing the feet',
      prompt: 'Can you get up there?',
      reply: {
        reasoning: 'Climb its side hand over hand, then sit on the title bar. Wave from up there.',
        reasoningStyle: 'tags',
        beatStyle: 'lfm',
        beats: [
          { say: 'Up we go.', act: { do: 'climb', window: 'demo' } },
          { say: 'Nice view from up here.', face: 'happy', act: { do: 'sit', at: 'center' } },
          {
            say: 'Hello down there!',
            face: 'happy',
            motions: [
              { part: 'arm_r', out: 80, forward: 10, twist: -80, at: 0, dur: 0.45, hold: 'beat' },
              { part: 'elbow_r', bend: 95, at: 0, dur: 0.45, hold: 'beat' },
              { part: 'arm_r', twist: -100, at: 0.5, dur: 0.2, hold: 'beat' },
              { part: 'arm_r', twist: -60, at: 0.72, dur: 0.2, hold: 'beat' },
              { part: 'arm_r', twist: -100, at: 0.94, dur: 0.2, hold: 'beat' },
            ],
            wait: 1.6,
          },
        ],
      },
    },
    {
      id: 'desk-jump',
      stage: true,
      title: 'Desktop: hop down, jump back up',
      prompt: 'Now get down from there.',
      reply: {
        beatStyle: 'jsonl',
        beats: [
          { say: 'Down I go.', act: 'down' },
          { say: 'And back up, the quick way.', face: 'focused', act: { do: 'jump', window: 'demo' } },
          { say: 'Easy.', face: 'happy', motions: [{ part: 'arms', out: 60, forward: 15, at: 0, hold: 'beat' }, { part: 'wrists', twist: 80, at: 0, hold: 'beat' }], act: 'down' },
        ],
      },
    },
    {
      id: 'desk-hide',
      stage: true,
      title: 'Desktop: walk behind a window and come out again',
      prompt: 'Where did you go?',
      reply: {
        beatStyle: 'hermes',
        beats: [
          { say: 'Now you see me.', act: { do: 'behind', window: 'demo' } },
          { say: 'Now you do not.', wait: 0.6 },
          { say: 'Here I am again.', face: 'happy', act: 'front' },
        ],
      },
    },
    {
      id: 'desk-pull',
      stage: true,
      title: 'Desktop: pull the window back, go home',
      prompt: 'Put it back where it was, please.',
      reply: {
        reasoning: 'Take hold of its edge and pull it back to where it was, then go home.',
        reasoningStyle: 'field',
        beatStyle: 'tool_beats',
        beats: [
          { say: 'Back where I found it.', act: { do: 'pull', window: 'demo', by: -away } },
          { say: 'Good as new.', face: 'happy', act: 'home' },
        ],
      },
    },
  ];
}

/** The scenes as listed in the test bench (default lay-out). */
export const DESKTOP_SCENES = Object.freeze(desktopScenes());

export const DESKTOP_SCENE_IDS = Object.freeze(DESKTOP_SCENES.map((scene) => scene.id));
