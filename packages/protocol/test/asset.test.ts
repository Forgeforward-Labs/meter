import { describe, expect, it } from 'vitest'
import { USDC_ISSUER, XLM, assetContract, assetOf, convert, isNative, parseAsset, rateText } from '../src'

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

describe('rates', () => {
  it('converts with exact integers, rounding up to a whole base unit', () => {
    expect(convert(20_000n, { num: '1', den: '10' })).toBe(2000n)
    expect(convert(20_000n, { num: '100000000', den: '909090909' })).toBe(2201n)
    expect(convert(0n, { num: '3', den: '7' })).toBe(0n)
    expect(() => convert(1n, { num: '0', den: '1' })).toThrow('positive')
    expect(rateText({ num: '100000000', den: '909090909' })).toBe('0.1100000')
  })
})
