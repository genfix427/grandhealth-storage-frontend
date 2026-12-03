export default {
  input: 'backend/lambda.mjs',
  platform: 'node',
  output: {
    file: 'backend/index.mjs',
    format: 'esm',
    codeSplitting: false,
    banner: '// Grand Health Storage Lambda. Generated with npm run build:lambda.',
  },
}
