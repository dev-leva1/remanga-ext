const STATUS = Object.freeze({
  PASS: 'pass',
  OVER_BUDGET: 'over-budget',
  MISSING_DATA: 'missing-data',
  ERROR: 'error'
});

function combineStatus({ hasError = false, hasMissingData = false, hasOverBudget = false } = {}) {
  if (hasError) {
    return STATUS.ERROR;
  }
  if (hasMissingData) {
    return STATUS.MISSING_DATA;
  }
  if (hasOverBudget) {
    return STATUS.OVER_BUDGET;
  }
  return STATUS.PASS;
}

module.exports = { STATUS, combineStatus };
