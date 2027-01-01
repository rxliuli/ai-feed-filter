import {
  BlobPlugin,
  ErrorPlugin,
  HeadersPlugin,
  ReadableStreamPlugin,
  RequestPlugin,
  ResponsePlugin,
  URLPlugin,
  URLSearchParamsPlugin,
  stringifyAsync as stringifyD,
  parse as parseD,
} from 'devaluex'

const plugins = [
  BlobPlugin,
  ErrorPlugin,
  HeadersPlugin,
  ReadableStreamPlugin,
  RequestPlugin,
  ResponsePlugin,
  URLPlugin,
  URLSearchParamsPlugin,
]

export async function stringify(value: any): Promise<string> {
  return stringifyD(value, { plugins })
}

export function parse(str: string): any {
  return parseD(str, { plugins })
}
