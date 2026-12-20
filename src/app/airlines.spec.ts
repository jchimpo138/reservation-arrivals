import { flightProblem } from '../../shared/flight-validation';
import { airlinesMatching, codeMismatch, COMMON_AIRLINES, settleCode } from './airlines';

describe('COMMON_AIRLINES', () => {
  it.each(COMMON_AIRLINES)('$name ($iata) passes the form’s own checks', ({ name, iata }) => {
    expect(flightProblem('airline', name)).toBeNull();
    expect(flightProblem('flightNumber', `${iata}123`)).toBeNull();
    expect(codeMismatch(name, `${iata} 123`)).toBe('');
  });
});

describe('airlinesMatching', () => {
  it.each([
    ['del', ['DL']],
    ['delta airlines', ['DL']],
    ['canada', ['AC']],
    ['b6', ['B6']],
    ['jal', ['JL']],
    ['Aeromé', ['AM']],
    ['viva aero', ['VB']],
    ['airlines', []],
    ['banana', []],
    ['  ', []],
  ])('finds %j', (typed, codes) => {
    expect(airlinesMatching(typed).map(({ iata }) => iata)).toEqual(codes);
  });
});

describe('settleCode', () => {
  it.each([
    ['1234', 'DL', 'DL1234'],
    ['DLDL1234', 'DL', 'DL1234'],
    ['DL dl 1234', 'DL', 'DL 1234'],
    ['DLAF123', 'DL', 'AF123'],
    ['DLDAL1234', 'DL', 'DAL1234'],
    ['DLB6123', 'DL', 'B6123'],
    ['B6B6123', 'B6', 'B6123'],
  ])('turns %s into one code and a number', (typed, code, settled) => {
    expect(settleCode(typed, code)).toBe(settled);
  });

  it.each([
    ['DL1234', 'DL'],
    ['dl-1234', 'DL'],
    ['AF123', 'DL'],
    ['B61234', 'B6'],
    ['BAW117', 'BA'],
    ['DLH123', 'DL'],
    ['DL', 'DL'],
    ['', 'DL'],
    ['1234', ''],
    ['banana', 'DL'],
  ])('leaves %j alone', (typed, code) => {
    expect(settleCode(typed, code)).toBe(typed);
  });
});

describe('codeMismatch', () => {
  it.each([
    ['Delta', 'UA123'],
    ['delta airlines', 'aa 123'],
    ['Delta', 'UA-123'],
    ['Aeroméxico', 'AA123'],
    ['JetBlue', 'F9123'],
    ['Hawaiian', 'AA123'],
    ['VivaAerobus', 'Y4123'],
  ])('questions %s with %s', (airline, flightNumber) => {
    expect(codeMismatch(airline, flightNumber)).toContain('please double-check.');
  });

  it.each([
    ['Hawaiian under Alaska’s code, since they merged', 'Hawaiian Airlines', 'AS123'],
    ['an airline not in the list', 'Banana Air', 'DL123'],
    ['a three-letter code', 'British Airways', 'BAW117'],
    ['a flight number still being typed', 'Delta', 'D'],
    ['blanks', '', ''],
  ])('says nothing for %s', (_, airline, flightNumber) => {
    expect(codeMismatch(airline, flightNumber)).toBe('');
  });
});
