// Keep interactive output readable. Tool calls pay for every indentation token.
export function printJSON(value, replacer, output = process.stdout) {
  output.write(JSON.stringify(value, replacer, output.isTTY ? 2 : 0) + '\n')
}
