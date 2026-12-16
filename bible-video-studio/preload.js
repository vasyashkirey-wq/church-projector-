// Міст між інтерфейсом і головним процесом: лише перелічені виклики.
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = [
  'app:info', 'settings:get', 'settings:set', 'settings:pickFile', 'voices:list', 'voicestudio:voices', 'claude:test',
  'bible:list', 'bible:import', 'bible:remove', 'bible:passage',
  'project:list', 'project:create', 'project:get', 'project:save', 'project:delete', 'project:makeShort', 'project:openFolder',
  'file:show', 'file:url',
  'scene:new', 'scene:pickImage', 'scene:clearImage', 'scene:image', 'scene:voice', 'scene:pickVideo', 'scene:pexelsVideo', 'agent:script', 'agent:video', 'agent:applyFix', 'trends:state', 'trends:search', 'trends:mine', 'trends:analyze', 'style:apply', 'scene:clearVideo',
  'project:importScript', 'hosts:addRef', 'hosts:removeRef',
  'job:script', 'job:images', 'job:voice', 'job:render', 'job:thumbnail', 'job:all', 'job:upload', 'job:cancel', 'job:running',
  'youtube:connect', 'youtube:channel', 'youtube:disconnect', 'open:external',
];

contextBridge.exposeInMainWorld('api', {
  call: async (channel, ...args) => {
    if (!CHANNELS.includes(channel)) throw new Error('Недозволений виклик: ' + channel);
    const r = await ipcRenderer.invoke(channel, ...args);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  onProgress: (cb) => ipcRenderer.on('job:progress', (e, p) => cb(p)),
});
