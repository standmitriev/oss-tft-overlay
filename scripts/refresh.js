const { refreshAll } = require("../electron/data");

refreshAll("cli")
  .then(({ meta }) => {
    console.log(
      `Wrote ${meta.comps.length} comps for ${meta.setName} patch ${meta.patch}`
    );
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
