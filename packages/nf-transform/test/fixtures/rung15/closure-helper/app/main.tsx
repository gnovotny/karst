// #136 ① — module-scope FuncDecl captured by a lifted call.
// Function capture through lowerBody evaluates `helper(1)`.
function helper(n: number) {
  return n + 1;
}

const root = <Text>{helper(1)}</Text>;
