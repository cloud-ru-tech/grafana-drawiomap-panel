# Glossary

**Problem**: one thing that the panel cannot show as normal. A problem is a data problem or a setup problem.
_Avoid_: warning (a warning is one severity), issue, status band row.

**Data problem**: a problem that comes from the data at view time: a failed query, or a group of cells with the same severity, text and query (for example "3 cells show old data (query A)"). Every viewer sees data problems.

**Setup problem**: a problem that only the dashboard author can fix: an error in the config, a diagram attribute, or saved settings of an old version. Only panel edit shows setup problems.

**Problem icon**: the floating triangle in the top-left corner of the panel. Its number is the count of the problems in the list, its colour is the worst severity. It opens the problem list. It never moves the diagram.
_Avoid_: warning badge, status band.

**Problem list**: the list that the problem icon opens. Each problem has a short line (what and where) and details (the cause and the fix).
