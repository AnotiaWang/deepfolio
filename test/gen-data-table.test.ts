import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseTableNumber } from '../shared/utils/table-number.ts'

describe('parseTableNumber', () => {
  it('handles raw numbers and invalid primitive values', () => {
    assert.equal(parseTableNumber(42, 'en'), 42)
    assert.equal(parseTableNumber(-3.14, 'nl'), -3.14)
    assert.equal(parseTableNumber(-0, 'en'), 0)
    assert.equal(parseTableNumber(Number.NaN, 'en'), null)
    assert.equal(parseTableNumber(Number.POSITIVE_INFINITY, 'en'), null)
    assert.equal(parseTableNumber(null, 'en'), null)
    assert.equal(parseTableNumber(undefined, 'en'), null)
    assert.equal(parseTableNumber({}, 'en'), null)
  })

  it('parses dual-separator numbers unambiguously regardless of locale', () => {
    assert.equal(parseTableNumber('1,234.56', 'en'), 1234.56)
    assert.equal(parseTableNumber('1,234.56', 'nl'), 1234.56)
    assert.equal(parseTableNumber('1.234,56', 'en'), 1234.56)
    assert.equal(parseTableNumber('1.234,56', 'nl'), 1234.56)
    assert.equal(parseTableNumber('1.234.567,89', 'de'), 1234567.89)
    assert.equal(parseTableNumber('1,234,567.89', 'zh'), 1234567.89)
    assert.equal(parseTableNumber('1,23,456.78', 'en-IN'), 123456.78)
  })

  it('disambiguates ambiguous single separators using locale', () => {
    assert.equal(parseTableNumber('1,234', 'en'), 1234)
    assert.equal(parseTableNumber('1.234', 'en'), 1.234)
    assert.equal(parseTableNumber('1,234', 'zh'), 1234)
    assert.equal(parseTableNumber('1.234', 'zh'), 1.234)
    assert.equal(parseTableNumber('1.234', 'nl'), 1234)
    assert.equal(parseTableNumber('1,234', 'nl'), 1.234)
    assert.equal(parseTableNumber('1.234', 'de'), 1234)
    assert.equal(parseTableNumber('1,234', 'de'), 1.234)
  })

  it('handles unambiguous single separators regardless of locale', () => {
    assert.equal(parseTableNumber('12.5', 'nl'), 12.5)
    assert.equal(parseTableNumber('12,5', 'en'), 12.5)
    assert.equal(parseTableNumber('12,34', 'en'), 12.34)
    assert.equal(parseTableNumber('12.3456', 'de'), 12.3456)
    assert.equal(parseTableNumber('0,123', 'en'), 0.123)
    assert.equal(parseTableNumber('0.123', 'nl'), 0.123)
    assert.equal(parseTableNumber('.5', 'en'), 0.5)
    assert.equal(parseTableNumber(',5', 'nl'), 0.5)
    assert.equal(parseTableNumber('1,234,567', 'nl'), 1234567)
    assert.equal(parseTableNumber('1.234.567', 'en'), 1234567)
  })

  it('strips currency symbols, percentages, whitespace, and unicode minus', () => {
    assert.equal(parseTableNumber('$1,234.50', 'en'), 1234.5)
    assert.equal(parseTableNumber('-$1,234.50', 'en'), -1234.5)
    assert.equal(parseTableNumber('−$1,234.50', 'en'), -1234.5)
    assert.equal(parseTableNumber('€ 1.234,56', 'nl'), 1234.56)
    assert.equal(parseTableNumber('−€\u00a01.234,56', 'de'), -1234.56)
    assert.equal(parseTableNumber('¥12,345', 'zh'), 12345)
    assert.equal(parseTableNumber('+12,5%', 'nl'), 12.5)
    assert.equal(parseTableNumber('-0.5%', 'en'), -0.5)
    assert.equal(parseTableNumber('1 234,56 €', 'fr-FR'), 1234.56)
  })

  it('rejects empty cells, dashes, version strings, and non-numeric text', () => {
    assert.equal(parseTableNumber('', 'en'), null)
    assert.equal(parseTableNumber('   ', 'en'), null)
    assert.equal(parseTableNumber('—', 'en'), null)
    assert.equal(parseTableNumber('–', 'en'), null)
    assert.equal(parseTableNumber('-', 'en'), null)
    assert.equal(parseTableNumber('N/A', 'en'), null)
    assert.equal(parseTableNumber('Q3 2024', 'en'), null)
    assert.equal(parseTableNumber('1.2.3', 'en'), null)
    assert.equal(parseTableNumber('1,2.3,4', 'en'), null)
    assert.equal(parseTableNumber('10 - 20', 'en'), null)
    assert.equal(parseTableNumber('10 20', 'en'), null)
    assert.equal(parseTableNumber('123abc', 'en'), null)
    assert.equal(parseTableNumber('12.', 'en'), null)
    assert.equal(parseTableNumber('12,', 'nl'), null)
  })
})
