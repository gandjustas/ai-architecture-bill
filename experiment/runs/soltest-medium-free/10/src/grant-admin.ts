import { runRoleGrant } from './grant-role';

runRoleGrant(process.argv[2], 'admin', process.argv[3], 'npm run admin:grant -- EMAIL [REGION]');
