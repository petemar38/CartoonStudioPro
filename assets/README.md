# Assets

| file | in this repository | used for |
| --- | --- | --- |
| `cornelius.fbx` | yes | the character: 33 Mixamo-named bones, the reference rig everything is built on |
| `characters/01_hoodie_zombie_rigged.fbx`, `characters/02_office_zombie_rigged.fbx` | no | the two other members of the cast (`core/characters.js`) |
| `mocap/Breathing Idle.fbx`, `mocap/Walking.fbx`, `mocap/Reacting.fbx` | no | analysis input only: `scripts/analyze-mocap.js` derives `renderer/puppet/mocap-profile.js` (rest pose, pace, gait) from them. The clips are never played. |

The zombie rigs and the Mixamo clips are not published here. Without them:

* the studio runs with Cornelius; picking a zombie in the Character panel reports that its file could not be loaded;
* `renderer/puppet/mocap-profile.js` is committed, so the puppet needs no clips;
* the tests that need these files skip and say so (`tests/helpers/assets.js`).

To use them, put the files at the paths above (byte-identical copies from the
cornelius-avatar project). The tests check their checksums. `.gitignore` keeps them out of commits.
