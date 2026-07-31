'use strict';

const fs = require('node:fs');
const path = require('node:path');

class JsonStore {
  constructor(filePath, initialData) {
    this.filePath = filePath;
    this.initialData = initialData;
    this.data = null;
    this.writeQueue = Promise.resolve();
  }

  async init() {
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await fs.promises.readFile(this.filePath, 'utf8');
      this.data = JSON.parse(raw);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        const backup = `${this.filePath}.corrupt-${Date.now()}`;
        try { await fs.promises.rename(this.filePath, backup); } catch (_) {}
      }
      this.data = structuredClone(this.initialData);
      const now = new Date().toISOString();
      this.data.meta.createdAt = now;
      this.data.meta.updatedAt = now;
      await this.save();
    }
    this.ensureShape();
    return this.data;
  }

  ensureShape() {
    const keys = ['users', 'circles', 'memberships', 'locations', 'places', 'alerts', 'messages', 'history', 'trips', 'sosEvents', 'mobileDevices'];
    this.data.meta ||= { version: 5, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    this.data.meta.version = 5;
    for (const key of keys) this.data[key] ||= [];
  }

  async save() {
    this.data.meta.updatedAt = new Date().toISOString();
    const payload = JSON.stringify(this.data, null, 2);
    const tempPath = `${this.filePath}.tmp`;
    this.writeQueue = this.writeQueue.then(async () => {
      await fs.promises.writeFile(tempPath, payload, 'utf8');
      try { await fs.promises.copyFile(this.filePath, `${this.filePath}.bak`); } catch (_) {}
      await fs.promises.rename(tempPath, this.filePath);
    });
    return this.writeQueue;
  }

  async mutate(mutator) {
    const result = await mutator(this.data);
    await this.save();
    return result;
  }
}

module.exports = { JsonStore };
