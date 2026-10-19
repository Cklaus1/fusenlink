/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'jsdom',
  setupFiles: ['./tests/setup.js'],
  setupFilesAfterEnv: ['./tests/setup-after-env.js'],
  transform: {
    '^.+\\.js$': 'babel-jest',
  },
  testMatch: ['**/tests/**/*.test.js'],
  collectCoverage: false, // opt-in: npm run test:cov
  coverageDirectory: 'coverage',
  collectCoverageFrom: [
    'src/**/*.js',
    'sidecar/server.js',
    'cli/**/*.js'
  ],
  moduleFileExtensions: ['js'],
  verbose: true
};