import {defineConfig} from 'vitest/config';
export default defineConfig({test:{exclude:['.local/**','node_modules/**','test/integration/**']}});
