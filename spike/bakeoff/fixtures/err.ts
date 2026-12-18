// Ground truth: 3 planted errors
// E1: type mismatch (string assigned to number)
const count: number = "not a number";
// E2: undefined function call
undefinedFunctionCall();
// E3: syntax error (missing closing brace at EOF would break parse; use missing paren instead)
console.log("unbalanced";
