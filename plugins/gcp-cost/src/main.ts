import { main } from './cli.js'
import { realSystem } from './system.js'

const outcome = await main(process.argv.slice(2), realSystem)
process.stdout.write(outcome.stdout)
process.stderr.write(outcome.stderr)
process.exitCode = outcome.code
