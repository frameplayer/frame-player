// The two functions of node's `vm` the tests' sandbox uses (`test-sandbox.ts`). The page is checked
// without node's types (`tsconfig.json` says why), and the tests that need the sandbox are checked
// with the rest rather than left out of the check for one import.
declare module 'node:vm' {
  const vm: {
    createContext(global: object): object;
    runInContext(code: string, context: object, options?: { filename?: string }): unknown;
  };
  export default vm;
}
