import { getDeploymentInfo } from './services/data-client.mjs';
import { initFundComparison } from './features/funds/comparison.mjs';

await getDeploymentInfo();
initFundComparison();
