/* Ground truth: 2 planted errors */
#include <stdio.h>
int main(void) {
    /* E1: undeclared identifier */
    printf("%d\n", missing_variable);
    /* E2: type mismatch in printf (passing pointer to %d) - actually let's do int to pointer */
    int x = 42;
    printf("%d\n", &x);
    return 0;
}
