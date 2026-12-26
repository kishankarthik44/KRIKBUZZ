export interface TeamSquad {
  name: string;
  shortName: string;
  players: readonly string[];
  bowlers: readonly string[];
}

export const DEMO_TEAM_A: TeamSquad = {
  name: 'Mumbai Mavericks',
  shortName: 'MUM',
  players: [
    'R. Sharma',
    'I. Kishan',
    'S. Yadav',
    'T. Varma',
    'H. Pandya',
    'N. Dhir',
    'R. Shepherd',
    'P. Chawla',
    'J. Bumrah',
    'A. Madhwal',
    'T. Boult',
  ],
  bowlers: [
    'J. Bumrah',
    'T. Boult',
    'H. Pandya',
    'P. Chawla',
    'A. Madhwal',
    'R. Shepherd',
  ],
};

export const DEMO_TEAM_B: TeamSquad = {
  name: 'Bengaluru Blazers',
  shortName: 'BLR',
  players: [
    'V. Kohli',
    'F. du Plessis',
    'R. Patidar',
    'G. Maxwell',
    'C. Green',
    'D. Karthik',
    'M. Lomror',
    'K. Sharma',
    'M. Siraj',
    'Y. Dayal',
    'L. Ferguson',
  ],
  bowlers: [
    'M. Siraj',
    'L. Ferguson',
    'Y. Dayal',
    'K. Sharma',
    'C. Green',
    'G. Maxwell',
  ],
};

export const DEMO_MATCH_META = {
  id: 'demo',
  title: 'Mumbai Mavericks vs Bengaluru Blazers — T20 Live',
  format: 'T20',
  oversPerInnings: 20,
  teamA: DEMO_TEAM_A,
  teamB: DEMO_TEAM_B,
} as const;
