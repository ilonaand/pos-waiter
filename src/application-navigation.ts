import type { ApplicationNavigationConfiguration } from '@gdmn/data-ui';

/** Application-owned. Omitted items use registered data pages. Custom screens
 * may select a custom presentation for the whole app or a specific route.
 * startScreen selects route:<path>, page:<id> or entity:<namespace>:<name>.
 * Keep the supplied root entry; register authored home screens at ordinary routes. */
export const applicationNavigation: ApplicationNavigationConfiguration = {
  presentation: 'custom',
  startScreen: 'route:/waiter',
  items: [{ id: 'waiter', label: 'Рабочее место официанта', href: '/waiter' }],
};
