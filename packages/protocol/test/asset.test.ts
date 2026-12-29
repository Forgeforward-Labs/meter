import { describe, expect, it } from 'vitest'
import { USDC_ISSUER, XLM, assetContract, assetOf, isNative, parseAsset } from '../src'

describe('assets', () => {
  it('parses XLM, USDC and CODE:ISSUER', () => {
    expect(parseAsset('XLM', 'stellar:testnet')).toEqual(XLM)
    expect(parseAsset('native', 'stellar:pubnet')).toEqual(XLM)
    expect(parseAsset('usdc', 'stellar:testnet')).toEqual({ code: 'USDC', issuer: USDC_ISSUER['stellar:testnet'] })
    expect(parseAsset('USDC', 'stellar:pubnet').issuer).toBe(USDC_ISSUER['stellar:pubnet'])
    const issuer = USDC_ISSUER['stellar:testnet']
    expect(parseAsset(`EURC:${issuer}`, 'stellar:testnet')).toEqual({ code: 'EURC', issuer })
    expect(() => parseAsset('USDC:nope', 'stellar:testnet')).toThrow('CODE:ISSUER')
  })
  it('derives the Stellar Asset Contract for each network', () => {
    expect(assetContract(XLM, 'stellar:testnet')).toBe('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC')
    expect(assetContract(parseAsset('USDC', 'stellar:testnet'), 'stellar:testnet')).toBe('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA')
    expect(assetContract(XLM, 'stellar:pubnet')).not.toBe(assetContract(XLM, 'stellar:testnet'))
  })
  it('treats a gateway without `asset` as XLM', () => {
    expect(assetOf({})).toEqual(XLM)
    expect(assetOf(null)).toEqual(XLM)
    expect(isNative(XLM)).toBe(true)
    expect(isNative(parseAsset('USDC', 'stellar:testnet'))).toBe(false)
  })
})
