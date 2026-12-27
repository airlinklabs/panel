/**
 * Airlink browser API client.
 *
 * Works in two modes:
 *   - API key (scripts, bookmarklets, external tools):
 *       const airlink = new Airlink({ baseUrl: 'https://panel.example.com', apiKey: 'al_...' });
 *   - session cookie (inside the panel origin):
 *       const airlink = new Airlink();  // sends credentials: 'include'
 *
 * Every method returns the parsed JSON body and throws an AirlinkError on a
 * non-2xx response. No build step and no dependency.
 */
(function (root) {
  'use strict';

  function AirlinkError(message, status, code, details) {
    var error = Error.call(this, message);
    this.name = 'AirlinkError';
    this.message = error.message || message;
    this.status = status || 0;
    this.code = code || 'UNKNOWN';
    this.details = details || null;
  }
  AirlinkError.prototype = Object.create(Error.prototype);
  AirlinkError.prototype.constructor = AirlinkError;

  function Airlink(options) {
    options = options || {};
    this.baseUrl = String(options.baseUrl || '').replace(/\/+$/, '');
    this.apiKey = options.apiKey || '';
  }

  Airlink.prototype.request = function (method, path, body, extraHeaders) {
    var self = this;
    var headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (self.apiKey) headers.Authorization = 'Bearer ' + self.apiKey;
    if (extraHeaders) {
      Object.keys(extraHeaders).forEach(function (key) { headers[key] = extraHeaders[key]; });
    }
    return fetch(self.baseUrl + path, {
      method: method,
      headers: headers,
      credentials: self.apiKey ? 'omit' : 'include',
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (error) { data = text; }
        if (!response.ok) {
          var message = data && data.error ? data.error : 'Request failed (' + response.status + ')';
          throw new AirlinkError(message, response.status, data && data.code, data && data.details);
        }
        return data;
      });
    });
  };

  Airlink.prototype.get = function (path) { return this.request('GET', path); };
  Airlink.prototype.post = function (path, body) { return this.request('POST', path, body); };
  Airlink.prototype.put = function (path, body) { return this.request('PUT', path, body); };
  Airlink.prototype.patch = function (path, body) { return this.request('PATCH', path, body); };
  Airlink.prototype.delete = function (path, body) { return this.request('DELETE', path, body); };

  // High-level helpers: each one mirrors an API endpoint.
  Airlink.prototype.health = function () { return this.get('/api/health'); };
  Airlink.prototype.me = function () { return this.get('/api/auth/me'); };

  Airlink.prototype.listServers = function () { return this.get('/api/servers'); };
  Airlink.prototype.getServer = function (uuid) {
    return this.get('/api/servers/' + encodeURIComponent(uuid));
  };
  Airlink.prototype.serverStatus = function (uuid) {
    return this.get('/api/servers/' + encodeURIComponent(uuid) + '/status');
  };
  Airlink.prototype.serverStats = function (uuid) {
    return this.get('/api/servers/' + encodeURIComponent(uuid) + '/stats');
  };
  Airlink.prototype.serverPower = function (uuid, action) {
    return this.post('/api/servers/' + encodeURIComponent(uuid) + '/power/' + encodeURIComponent(action));
  };
  Airlink.prototype.sendCommand = function (uuid, command) {
    return this.post('/api/servers/' + encodeURIComponent(uuid) + '/console/command', { command: command });
  };
  Airlink.prototype.listFiles = function (uuid, path) {
    return this.get('/api/servers/' + encodeURIComponent(uuid) + '/files?path=' + encodeURIComponent(path || '/'));
  };
  Airlink.prototype.readFile = function (uuid, path) {
    return this.get('/api/servers/' + encodeURIComponent(uuid) + '/files/content?path=' + encodeURIComponent(path));
  };
  Airlink.prototype.saveFile = function (uuid, path, content) {
    return this.post('/api/servers/' + encodeURIComponent(uuid) + '/files/save', { path: path, content: content });
  };

  Airlink.prototype.listBackups = function (uuid) {
    return this.get('/api/servers/' + encodeURIComponent(uuid) + '/backups');
  };
  Airlink.prototype.createBackup = function (uuid, name) {
    return this.post('/api/servers/' + encodeURIComponent(uuid) + '/backups', { name: name });
  };
  Airlink.prototype.restoreBackup = function (uuid, id) {
    return this.post('/api/servers/' + encodeURIComponent(uuid) + '/backups/' + encodeURIComponent(id) + '/restore');
  };
  Airlink.prototype.deleteBackup = function (uuid, id) {
    return this.delete('/api/servers/' + encodeURIComponent(uuid) + '/backups/' + encodeURIComponent(id));
  };
  Airlink.prototype.listSftp = function (uuid) {
    return this.get('/api/servers/' + encodeURIComponent(uuid) + '/sftp');
  };
  Airlink.prototype.createSftp = function (uuid) {
    return this.post('/api/servers/' + encodeURIComponent(uuid) + '/sftp');
  };
  Airlink.prototype.revokeSftp = function (uuid) {
    return this.delete('/api/servers/' + encodeURIComponent(uuid) + '/sftp');
  };
  Airlink.prototype.listWorlds = function (uuid) {
    return this.get('/api/servers/' + encodeURIComponent(uuid) + '/worlds');
  };
  Airlink.prototype.acceptEula = function (uuid) {
    return this.post('/api/servers/' + encodeURIComponent(uuid) + '/eula', { accept: true });
  };
  Airlink.prototype.reinstallServer = function (uuid) {
    return this.post('/api/servers/' + encodeURIComponent(uuid) + '/reinstall');
  };
  Airlink.prototype.listPlayers = function (uuid) {
    return this.get('/api/servers/' + encodeURIComponent(uuid) + '/players');
  };
  Airlink.prototype.startup = function (uuid) {
    return this.get('/api/servers/' + encodeURIComponent(uuid) + '/startup');
  };
  Airlink.prototype.saveStartup = function (uuid, changes) {
    return this.put('/api/servers/' + encodeURIComponent(uuid) + '/startup', changes);
  };
  Airlink.prototype.listFolders = function () { return this.get('/api/folders'); };
  Airlink.prototype.createFolder = function (name) { return this.post('/api/folders', { name: name }); };
  Airlink.prototype.renameFolder = function (id, name) {
    return this.patch('/api/folders/' + encodeURIComponent(id), { name: name });
  };
  Airlink.prototype.deleteFolder = function (id) {
    return this.delete('/api/folders/' + encodeURIComponent(id));
  };
  Airlink.prototype.moveServerToFolder = function (folderId, serverUUID) {
    return this.post('/api/folders/' + encodeURIComponent(folderId) + '/servers', { serverUUID: serverUUID });
  };
  Airlink.prototype.search = function (query) {
    return this.get('/api/search?q=' + encodeURIComponent(query || ''));
  };
  Airlink.prototype.adminAnalytics = function () { return this.get('/api/admin/analytics/summary'); };
  Airlink.prototype.collectAnalytics = function () { return this.post('/api/admin/analytics/collect'); };

  Airlink.prototype.listNodes = function () { return this.get('/api/v1/nodes'); };
  Airlink.prototype.listUsers = function () { return this.get('/api/v1/users'); };
  Airlink.prototype.listImages = function () { return this.get('/api/images'); };

  Airlink.prototype.mcp = function (method, params) {
    return this.request('POST', '/api/mcp', { jsonrpc: '2.0', id: Date.now(), method: method, params: params || {} });
  };

  root.Airlink = Airlink;
  root.AirlinkError = AirlinkError;
})(typeof window !== 'undefined' ? window : globalThis);
