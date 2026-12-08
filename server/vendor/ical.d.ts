// The part of ical.js 2.2.1's API that server/calendar.ts uses. Its own types
// live in the package, which a managed install does not have.
declare namespace ICAL {
  class Time {
    isDate: boolean;
    toJSDate(): Date;
  }
  class Property {
    getParameter(name: string): string | string[] | undefined;
    getFirstValue(): unknown;
  }
  class Component {
    constructor(jCal: unknown[] | string, parent?: Component);
    getAllSubcomponents(name?: string): Component[];
    getFirstPropertyValue(name?: string): unknown;
  }
  interface RecurIterator {
    next(): Time | null | undefined;
  }
  interface OccurrenceDetails {
    recurrenceId: Time;
    item: Event;
    startDate: Time;
    endDate: Time;
  }
  class Event {
    constructor(component?: Component, options?: object);
    component: Component;
    uid: string;
    summary: string;
    location: string;
    description: string;
    organizer: string;
    startDate: Time;
    endDate: Time;
    attendees: Property[];
    isRecurring(): boolean;
    isRecurrenceException(): boolean;
    relateException(event: Event): void;
    iterator(startTime?: Time): RecurIterator;
    getOccurrenceDetails(occurrence: Time): OccurrenceDetails;
  }
  const TimezoneService: { register(zone: Component | unknown, name?: string): void };
  function parse(input: string): unknown[];
}
export default ICAL;
