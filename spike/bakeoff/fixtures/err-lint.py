# Ground truth: 2 planted LINT errors, file is syntactically VALID
# (separated from err.py so ruff can run lint rules, which it suppresses on unparseable files)
# E1: undefined name
print(result_value)
# E2: unused import
import os