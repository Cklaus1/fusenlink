// Runs before each test file, after the Jest framework is installed.
import { installStorageFake } from './helpers/storage-fake.js';

// Fresh in-memory chrome.storage.local for every test (see helpers/storage-fake.js).
beforeEach(() => {
  installStorageFake();
});
