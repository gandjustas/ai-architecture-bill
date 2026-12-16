import { runRoleGrant } from './grant-role';

runRoleGrant(process.argv[2], 'admin', 'npm run admin:grant -- EMAIL');
