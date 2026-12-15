import { TestBed } from '@angular/core/testing';

import { PitStore } from '../pit/pit-store';
import { ChannelStore } from './channel-store';

describe('ChannelStore', () => {
  let store: ChannelStore;
  let pit: PitStore;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    store = TestBed.inject(ChannelStore);
    pit = TestBed.inject(PitStore);
  });

  const ids = () => store.columns().map((c) => c.channelId);

  it('starts with a default set of columns and a line per car of the event', () => {
    expect(ids()).toEqual([
      'CoolantTemp',
      'OilTemp',
      'OilPress',
      'FuelPress',
      'FuelLevel',
      'FuelUsed',
    ]);
    expect(store.cars().map((c) => c.number)).toEqual(['42', '7', '119']);
  });

  it('has a value only for the channels a car sends', () => {
    const [car42, , car119] = store.cars();
    expect(car42.values['CoolantTemp']?.value).toBeGreaterThan(150);
    expect(car42.values['BoostPress']).toBeUndefined();
    expect(car119.values['BoostPress']).toBeDefined();
    expect(car119.values['TireFLPress']).toBeUndefined();
    expect(store.format('TireFLPress', car119.values['TireFLPress'])).toBe('—');
    expect(store.format('TireFLPress', { value: 31.26, at: 0 })).toBe('31.3');
  });

  it('keeps the last values of a car that stopped sending', () => {
    // Car 7 loses its signal part way through the mock race.
    const car7 = store.cars()[1];
    expect(car7.link).toBe('lost');
    expect(car7.lastAt).toBeLessThan(pit.now());
    const before = car7.values['CoolantTemp']?.value;
    store.pulse.update((n) => n + 1);
    expect(store.cars()[1].values['CoolantTemp']?.value).toBe(before);
    expect(store.cars()[0].link).toBe('connected');
  });

  it('shows a car with no telemetry set up as having none', () => {
    const event = pit.event();
    pit.saveCar({ ...pit.cars()[0], id: 'car-new', number: '88' });
    pit.saveEvent({ ...event, entries: [...event.entries, { carId: 'car-new', driverIds: [] }] });
    const added = store.cars().find((c) => c.number === '88')!;
    expect(added.link).toBe('none');
    expect(added.values).toEqual({});
  });

  it('adds, renames, moves and removes columns, and remembers them', () => {
    store.toggleColumn('GPSSpeed');
    expect(ids().at(-1)).toBe('GPSSpeed');
    store.toggleColumn('OilTemp');
    expect(store.isShown('OilTemp')).toBe(false);

    store.renameColumn('GPSSpeed', ' Speed ');
    expect(store.label(store.columns().at(-1)!)).toBe('Speed');
    store.renameColumn('GPSSpeed', '');
    expect(store.label(store.columns().at(-1)!)).toBe('GPSSpeed');

    store.moveColumn('GPSSpeed', 'CoolantTemp', 'before');
    expect(ids()[0]).toBe('GPSSpeed');
    store.moveColumn('GPSSpeed', 'OilPress', 'after');
    expect(ids().slice(0, 3)).toEqual(['CoolantTemp', 'OilPress', 'GPSSpeed']);
    store.nudgeColumn('GPSSpeed', -1);
    expect(ids().slice(0, 3)).toEqual(['CoolantTemp', 'GPSSpeed', 'OilPress']);
    store.nudgeColumn('CoolantTemp', -1);
    expect(ids()[0]).toBe('CoolantTemp');

    store.removeColumn('FuelUsed');
    expect(JSON.parse(localStorage.getItem('pit.channelColumns')!)).toEqual(store.columns());
  });

  it('offers the channels the cars of the event send, with which cars', () => {
    const boost = store.choices().find((c) => c.channel.id === 'BoostPress')!;
    expect(boost.carNumbers).toEqual(['119']);
    expect(store.choices()[0].channel.isReserved).toBe(true);
    expect(store.choices().at(-1)!.channel.isReserved).toBe(false);
  });
});
